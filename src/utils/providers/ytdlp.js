const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const sharp = require("sharp");
const mediaUtil = require("../media");
const cookies = require("../cookies");

/**
 * Every download command routes through yt-dlp rather than a per-site scraper
 * API. It supports YouTube, TikTok, Instagram, Facebook, Pinterest, Twitter,
 * Reddit and SoundCloud from one interface, and — crucially — it updates
 * itself when those sites change, which hand-rolled scrapers do not.
 */
const APP_ROOT = path.join(__dirname, "..", "..", "..");

/**
 * Find a binary that may not be on PATH.
 *
 * Panels like Pterodactyl give you no root, so yt-dlp and deno can't be
 * installed system-wide — but both are single static binaries that can simply
 * be dropped next to the bot. Checking the app root makes that work with no
 * environment variables and no custom startup command.
 */
function localBinary(name, envVar) {
  if (process.env[envVar] && fs.existsSync(process.env[envVar])) return process.env[envVar];
  const beside = path.join(APP_ROOT, name);
  if (fs.existsSync(beside)) return beside;
  return null;
}

const BIN = localBinary("yt-dlp", "YTDLP_PATH") || "yt-dlp";

// WhatsApp rejects media much beyond this; failing early beats a long download
// that can never be delivered.
const MAX_BYTES = 48 * 1024 * 1024;

/**
 * The formats one YouTube player client hands out can be refused while
 * another's work, so a few are tried in turn. `default` goes first: it's
 * yt-dlp's own pick of whatever works best at the moment. None of these needs a
 * Proof-of-Origin token, which can take most of a minute to make.
 */
const YT_CLIENTS = ["default", "tv", "web_safari"];

/**
 * "Sign in to confirm you're not a bot" is different: YouTube has turned this
 * server's address away, as it does with most datacentres, and every client
 * hears the same. So it's asked twice at most, and then left alone for a while
 * — songs come from SoundCloud meanwhile. Cookies (YT_COOKIES) or another
 * address are the only things that lift it.
 */
const isBotCheck = (message) => /not a bot/i.test(String(message));
const BLOCK_TTL = 15 * 60_000;
let blockedUntil = 0;
const youtubeBlocked = () => Date.now() < blockedUntil;

/**
 * Errors worth retrying on a different player client.
 *
 * Bot checks are the obvious ones, but a 403 on a format URL is just as
 * client-specific — the formats one client hands out can be refused while
 * another's work, and it's often transient. Treating those as fatal meant a
 * single bad roll failed the whole command.
 */
const isRetryable = (message) =>
  /Sign in to confirm|not a bot|confirm your age|429|Too Many Requests|HTTP Error 403|Forbidden|unable to download video data|fragment.*not found|Requested format is not available|No video formats|nothing to download/i.test(
    String(message)
  );

/** Shared flags for every YouTube call. */
function youtubeArgs(client) {
  const args = ["--no-warnings", "--no-playlist"];

  // yt-dlp needs a JS runtime to decipher YouTube signatures. It finds deno on
  // PATH by itself (the Docker image installs it there); this covers the case
  // where deno was dropped beside the bot instead, which is the only option
  // on a panel with no root.
  const deno = localBinary("deno", "DENO_PATH");
  if (deno && !process.env.DENO_ON_PATH) args.push("--js-runtimes", `deno:${deno}`);

  // Where to make Proof-of-Origin tokens, for when yt-dlp picks a client that
  // needs one. Set by the Docker image; absent elsewhere, in which case yt-dlp
  // simply carries on without.
  if (process.env.BGUTIL_POT_SCRIPT && fs.existsSync(process.env.BGUTIL_POT_SCRIPT)) {
    args.push("--extractor-args", `youtubepot-bgutilscript:script_path=${process.env.BGUTIL_POT_SCRIPT}`);
  }

  // Cookies from a logged-in browser are what gets past the bot check. They can
  // get that account flagged when used from a datacentre, so it stays opt-in.
  const jar = cookies.file("YT_COOKIES", "youtube.com");
  if (jar) args.push("--cookies", jar);
  if (client && client !== "default") {
    args.push("--extractor-args", `youtube:player_client=${client}`);
  }
  return args;
}

const isYouTube = (url) => /(?:youtube\.com|youtu\.be)/i.test(String(url));

function run(args, { timeout = 180_000, okCodes = [0] } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(BIN, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Download timed out."));
    }, timeout);

    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(
        err.code === "ENOENT"
          ? new Error("yt-dlp is not installed on this server. Add it, or use the Docker image which bundles it.")
          : err
      );
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (okCodes.includes(code)) return resolve(stdout);
      const reason = String(stderr).split("\n").filter(Boolean).pop() || `exit ${code}`;
      reject(new Error(reason.replace(/^ERROR:\s*/i, "")));
    });
  });
}

/**
 * Run a yt-dlp operation, retrying on a different player client when YouTube
 * refuses. Non-YouTube URLs, and errors that a different client won't fix,
 * fail on the first try — retrying those would only be slow.
 *
 * A fallback client that worked once is tried first for a short while, so a
 * blocked `default` doesn't tax every subsequent call. It deliberately expires:
 * `default` offers far more formats than the fallbacks (27 vs 5 on a sample
 * video, 5 with audio vs 1), and some fallbacks return no formats at all for
 * some videos. Sticking to one permanently degrades every later request.
 */
const PREFERENCE_TTL = 10 * 60_000;
let preferred = null;

function clientOrder() {
  const stale = !preferred || Date.now() - preferred.at > PREFERENCE_TTL;
  if (stale) {
    preferred = null;
    return YT_CLIENTS;
  }
  return [preferred.client, ...YT_CLIENTS.filter((c) => c !== preferred.client)];
}

async function withClientFallback(url, operation) {
  if (!isYouTube(url)) return operation(null);

  let refusals = 0;
  let last;
  for (const client of clientOrder()) {
    try {
      const result = await operation(client);
      // Only worth remembering a fallback — `default` is already tried first.
      preferred = client === "default" ? null : { client, at: Date.now() };
      return result;
    } catch (err) {
      if (!isRetryable(err.message)) throw err;
      if (preferred?.client === client) preferred = null;
      last = err;
      console.log(`  ↳ "${client}" client failed (${err.message.split("\n")[0].slice(0, 60)})`);
      if (isBotCheck(err.message) && (++refusals === 2 || youtubeBlocked())) break;
    }
  }

  if (!refusals) throw last;
  if (!youtubeBlocked()) {
    console.log(`  ↳ YouTube is refusing this server's address — songs come from SoundCloud for the next ${BLOCK_TTL / 60_000} minutes`);
  }
  blockedUntil = Date.now() + BLOCK_TTL;
  throw new Error(
    "YouTube is refusing this server right now — it asks it to \"confirm you're not a bot\", as it does with most cloud hosts.\n\n" +
      (cookies.file("YT_COOKIES", "youtube.com")
        ? "YouTube cookies are set (YT_COOKIES), so they have probably expired. The owner should export fresh ones."
        : "Songs still work by name, through SoundCloud. For videos, the owner can add YouTube cookies (YT_COOKIES — see the README).")
  );
}

async function available() {
  try {
    await run(["--version"], { timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

/** Metadata only — title, duration, thumbnail, uploader. */
async function info(url) {
  const raw = await withClientFallback(url, (client) =>
    run(["-J", ...youtubeArgs(client), url], { timeout: 60_000 })
  );
  const data = JSON.parse(raw);
  return {
    id: data.id,
    title: data.title || "Unknown",
    uploader: data.uploader || data.channel || "Unknown",
    duration: data.duration || 0,
    thumbnail: data.thumbnail || null,
    url: data.webpage_url || url,
    views: data.view_count || 0,
    description: data.description || "",
  };
}

/** YouTube search — returns lightweight results for `.yts` / `.play`. */
async function search(query, limit = 5) {
  const raw = await withClientFallback("https://youtube.com/", (client) =>
    run(["-J", "--flat-playlist", ...youtubeArgs(client), `ytsearch${limit}:${query}`], { timeout: 60_000 })
  );
  const data = JSON.parse(raw);
  return (data.entries || []).map((e) => ({
    id: e.id,
    title: e.title || "Unknown",
    uploader: e.uploader || e.channel || "Unknown",
    duration: e.duration || 0,
    url: e.url?.startsWith("http") ? e.url : `https://www.youtube.com/watch?v=${e.id}`,
  }));
}

// Versions nobody means unless they say so.
const VARIANT = /\b(remix|cover|sped ?up|fast|slowed|reverb|live|instrumental|karaoke|mash-?up|edit|nightcore|8d|type beat|acoustic|bootleg|snippet|tutorial|reaction|mix|refix|re-?flip|flip|freestyle|repitched|dance)\b/gi;
const PREVIEW = 31; // seconds — what SoundCloud serves of songs it only sells
const LONGEST = 45 * 60; // about what fits in MAX_BYTES at 128K
const plain = (text) => String(text || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
const wordsOf = (text) => plain(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const FILLER = new Set("by ft feat featuring the a an and official audio video music lyrics lyric visualizer visualiser hd hq mp3 prod song".split(" "));

/**
 * SoundCloud results, likeliest first: the ones that name what was asked for
 * and little else, aren't some other version of it, and that people play. The
 * best match is usually the artist's own upload. That one is often locked, but
 * its length gives away which of the others are the same recording.
 */
function rank(query, results) {
  const asked = new Set(wordsOf(query));
  const wanted = [...asked].filter((w) => !FILLER.has(w));
  const score = (r) => {
    const title = new Set(wordsOf(r.title));
    const uploader = plain(r.uploader).replace(/[^\p{L}\p{N}]+/gu, "");
    const has = (w) => title.has(w) || (w.length > 2 && uploader.includes(w)); // "rema" is "heisrema"
    const named = wanted.length ? wanted.filter(has).length / wanted.length : 1;
    const extra = [...title].filter((w) => !asked.has(w) && !FILLER.has(w)).length;
    const variants = (plain(`${r.title} ${r.uploader}`).match(VARIANT) || []).filter((v) => !plain(query).includes(v)).length;
    return named * 4 - Math.min(2, variants) * 1.5 - Math.min(6, extra) * 0.25 - (r.duration > 900 ? 2 : 0) + Math.log10((r.views || 0) + 1) / 8;
  };
  const scored = results
    .filter((r) => !r.duration || (r.duration > PREVIEW && r.duration < LONGEST))
    .map((r) => ({ r, s: score(r) }))
    .sort((a, b) => b.s - a.s);
  const length = scored[0]?.r.duration;
  for (const it of scored) if (length && Math.abs(it.r.duration - length) <= 4) it.s += 1;
  return scored.sort((a, b) => b.s - a.s).map(({ r }) => r);
}

/**
 * SoundCloud search. Unlike YouTube it isn't bot-checked, so it needs none of
 * the player-client fallback or PoT machinery — a plain scsearch does it.
 */
async function scSearch(query, limit = 5) {
  const raw = await run(
    ["-J", "--flat-playlist", "--no-warnings", `scsearch${limit}:${query}`],
    { timeout: 60_000 }
  );
  const data = JSON.parse(raw);
  return (data.entries || [])
    .filter((e) => e && e.url)
    .map((e) => ({
      id: e.id,
      title: e.title || "Unknown",
      uploader: e.uploader || e.channel || "Unknown",
      duration: e.duration || 0,
      views: e.view_count || 0,
      url: e.url,
    }));
}

async function withTempDir(fn) {
  const dir = path.join(os.tmpdir(), `dl-${crypto.randomBytes(6).toString("hex")}`);
  await fs.promises.mkdir(dir, { recursive: true });
  try {
    return await fn(dir);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** What finished downloading into `dir`; a failed attempt can leave a partial file behind. */
const finished = async (dir) => (await fs.promises.readdir(dir)).filter((f) => !/\.(part|ytdl)(-Frag\d+)?$/.test(f));

async function readOnlyFile(dir) {
  const files = await finished(dir);
  if (!files.length) throw new Error("Nothing was downloaded.");
  const file = path.join(dir, files[0]);
  const stat = await fs.promises.stat(file);
  if (stat.size > MAX_BYTES) {
    throw new Error(`That file is ${(stat.size / 1048576).toFixed(0)} MB — too big to send on WhatsApp.`);
  }
  return { buffer: await fs.promises.readFile(file), name: files[0], size: stat.size };
}

/** Shape the metadata yt-dlp prints into what callers expect. */
const shapeMeta = (data, url) => ({
  id: data?.id,
  title: data?.title || "Unknown",
  uploader: data?.uploader || data?.channel || "Unknown",
  duration: data?.duration || 0,
  thumbnail: data?.thumbnail || null,
  url: data?.webpage_url || url,
  views: data?.view_count || 0,
  description: data?.description || "",
});

/**
 * Download, and take the metadata from the same invocation.
 *
 * Fetching metadata separately first meant two network round trips per
 * command, and — once the bot-check retry existed — two full client walks.
 * --print-json emits the info JSON alongside the download, so one call does
 * both.
 */
async function fetchMedia(url, buildArgs) {
  return withTempDir(async (dir) => {
    const stdout = await withClientFallback(url, (client) =>
      run([...buildArgs(dir, client), "--print-json", url])
    );
    if (isYouTube(url)) blockedUntil = 0; // it let us in
    return collect(dir, stdout, url);
  });
}

/** The one file in `dir`, with the metadata yt-dlp printed about it. */
async function collect(dir, stdout, url) {
  let meta = {};
  // --print-json emits one JSON object per download; progress lines can be
  // interleaved, so take the last line that actually parses.
  for (const line of String(stdout).split("\n").reverse()) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      meta = JSON.parse(trimmed);
      break;
    } catch {}
  }

  const file = await readOnlyFile(dir);
  return { ...file, meta: shapeMeta(meta, url) };
}

/**
 * The best match for some words on SoundCloud, as mp3, or null.
 *
 * Labels lock many official uploads (DRM), and those can't be downloaded. So
 * yt-dlp gets the whole ranked list and stops at the first one that works.
 */
async function scAudio(query) {
  const found = rank(query, await scSearch(query, 20)).slice(0, 10);
  if (!found.length) return null;
  return withTempDir(async (dir) => {
    const stdout = await run([
      "-f", "bestaudio/best",
      "-x", "--audio-format", "mp3", "--audio-quality", "128K",
      "--no-warnings", "--no-playlist", "--concurrent-fragments", "4",
      "--ignore-errors", "--max-downloads", "1", "--match-filters", `duration>${PREVIEW}`,
      "-o", path.join(dir, "%(title).80s.%(ext)s"),
      "--print-json",
      ...found.map((r) => r.url),
    ], { okCodes: [0, 1, 101] }); // 101: stopped at --max-downloads; 1: some were locked
    if (!(await finished(dir)).length) return null;
    return collect(dir, stdout, found[0].url);
  });
}

/** What a YouTube video is called, from its public embed data, which isn't bot-checked. */
async function titleOf(url) {
  const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!res?.ok) return null;
  const { title = "", author_name: author = "" } = await res.json().catch(() => ({}));
  const name = title.replace(/[([][^)\]]*\b(official|video|audio|lyrics?|visuali[sz]er|hd|hq|4k|mv)\b[^)\]]*[)\]]/gi, " ").replace(/\s+/g, " ").trim();
  if (!name) return null;
  return /\s[-–—|]\s/.test(name) ? name : `${author.replace(/( - Topic|VEVO)$/i, "")} ${name}`.trim();
}

const YT_LINK = /https?:\/\/(?:\w+\.)?(?:youtube\.com|youtu\.be)\/\S+/i;

/**
 * A song as mp3, from its name or a YouTube link: from YouTube, or from
 * SoundCloud when YouTube won't have us. Null if neither has it.
 */
async function song(input) {
  const link = String(input).match(YT_LINK)?.[0];
  let failure = null;
  if (!youtubeBlocked()) {
    try {
      const url = link || (await search(input, 1))[0]?.url;
      if (url) return { ...(await audio(url)), source: "YouTube" };
    } catch (err) {
      failure = err;
    }
  }

  const query = link ? await titleOf(link) : input;
  if (query) {
    try {
      const found = await scAudio(query);
      if (found) return { ...found, source: "SoundCloud" };
    } catch (err) {
      console.log(`  ↳ SoundCloud failed too (${err.message.split("\n")[0].slice(0, 80)})`);
    }
  }
  if (youtubeBlocked()) throw new Error("YouTube is refusing this server right now, and SoundCloud has no copy that can be downloaded. Try wording it differently, or add the artist's name.");
  if (failure) throw failure;
  return null;
}

/** Audio as mp3, for `.song` / `.yta` / `.mp3` / `.spotify`. */
async function audio(url) {
  return fetchMedia(url, (dir, client) => [
    "-f", "bestaudio/best",
    "-x", "--audio-format", "mp3", "--audio-quality", "128K",
    ...youtubeArgs(client),
    "-o", path.join(dir, "%(title).80s.%(ext)s"),
  ]);
}

/** Video as mp4, height-capped so the result stays sendable. */
async function video(url, maxHeight = 480) {
  return fetchMedia(url, (dir, client) => [
    // Ends in a plain best/best so a client that only offers non-mp4 or
    // unlabelled formats still yields something downloadable instead of
    // "Requested format is not available" — ffmpeg re-containers to mp4.
    "-f", `bestvideo[height<=${maxHeight}]+bestaudio/best[height<=${maxHeight}]/bestvideo+bestaudio/best`,
    "-S", "res,vbr",
    "--merge-output-format", "mp4",
    ...youtubeArgs(client),
    "-o", path.join(dir, "%(title).80s.%(ext)s"),
  ]);
}

/** Images or videos from a social post — Instagram, TikTok, Facebook, Pinterest. */
// TikTok's webpage endpoint returns a verification challenge to datacentre IPs
// — surfacing as "Unexpected response from webpage request". Forcing the mobile
// API via api_hostname sidesteps the webpage entirely; the hostnames rotate, so
// a few are tried before falling back to the default path.
const TIKTOK_API_HOSTS = [
  "api16-normal-c-useast1a.tiktokv.com",
  "api22-normal-c-useast2a.tiktokv.com",
  "api19-normal-c-useast1a.tiktokv.com",
];

/**
 * yt-dlp needs ffmpeg to merge the separate video and audio streams that
 * Instagram (and most sites) serve their best quality as. On a panel the only
 * ffmpeg is the npm-bundled one, which isn't on PATH, so yt-dlp can't find it
 * and the merge fails. Point it at the same binary the bot uses — but only when
 * PATH has none, so the Docker image keeps its system ffmpeg (and ffprobe).
 */
const onPath = (name) =>
  String(process.env.PATH || "")
    .split(path.delimiter)
    .some((dir) => dir && fs.existsSync(path.join(dir, name)));

const FFMPEG_ARGS =
  process.env.FFMPEG_PATH || (!onPath("ffmpeg") && mediaUtil.FFMPEG_BIN !== "ffmpeg")
    ? ["--ffmpeg-location", mediaUtil.FFMPEG_BIN]
    : [];

const VIDEO_EXT = /\.(mp4|m4v|mkv|webm|mov)$/i;
const IMAGE_EXT = /\.(jpe?g|png|webp|avif|heic|gif)$/i;

/** WhatsApp images should be JPEG or PNG; thumbnails often arrive as WebP. */
async function toSendableImage(file) {
  const buffer = await fs.promises.readFile(file);
  const { format } = await sharp(buffer).metadata();
  if (format === "jpeg" || format === "png") return buffer;
  return sharp(buffer, { animated: false }).jpeg({ quality: 90 }).toBuffer();
}

/** The first info JSON yt-dlp printed — the post itself, or a carousel's first item. */
function firstInfo(stdout) {
  for (const line of String(stdout || "").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      return JSON.parse(trimmed);
    } catch {}
  }
  return null;
}

/**
 * Download every item of a post and return { files, meta }.
 *
 * `photos: true` also saves each item's image (yt-dlp's "thumbnail"), which is
 * the only way to get photo posts out of it: yt-dlp is a video tool and calls
 * an Instagram photo "No video formats found". With the error ignored, a photo
 * entry still writes its image, and a video entry's image is simply dropped in
 * favour of the video.
 *
 * `args` carries site-specific flags, e.g. Instagram cookies.
 */
async function media(url, { args = [], photos = false } = {}) {
  const isTikTok = /tiktok\.com/i.test(String(url));

  // Prefer H.264 first, and only then the highest resolution and bitrate.
  // Sorting on resolution alone picked Instagram's best renditions, which are
  // increasingly VP9/AV1 — WhatsApp accepts those and then won't play them.
  // Video and audio arriving as separate streams are merged to mp4.
  // --print-json carries the metadata out of the same call, so the site is hit
  // once per command rather than twice (Instagram rate-limits servers hard).
  const download = (dir, extra = []) =>
    run([
      "-f", "bv*+ba/b",
      "-S", "vcodec:h264,res,vbr,acodec:aac,ext:mp4:m4a",
      "--merge-output-format", "mp4",
      "--no-warnings",
      "--print-json",
      ...FFMPEG_ARGS,
      ...(photos
        ? ["--write-thumbnail", "--ignore-no-formats-error", "--no-write-playlist-metafiles"]
        : []),
      ...args,
      ...extra,
      "-o", path.join(dir, "%(autonumber)s.%(ext)s"),
      url,
    ]);

  let stdout = "";
  const files = await withTempDir(async (dir) => {
    let failure = null;
    if (isTikTok) {
      let lastErr;
      for (const host of TIKTOK_API_HOSTS) {
        try {
          stdout = await download(dir, ["--extractor-args", `tiktok:api_hostname=${host}`]);
          lastErr = null;
          break;
        } catch (e) {
          lastErr = e;
        }
      }
      // If every API host refused, try the plain webpage path once — it works
      // when the mobile API itself is having a bad day.
      if (lastErr) stdout = await download(dir).catch(() => { throw lastErr; });
    } else {
      // A carousel can fail on one item and still deliver the rest, so an
      // error only counts if nothing usable was written.
      stdout = await download(dir).catch((err) => {
        failure = err;
        return "";
      });
    }

    // Group by item: "00001.mp4" and its image "00001.jpg" are the same entry.
    const items = new Map();
    for (const name of (await fs.promises.readdir(dir)).sort()) {
      // Skip yt-dlp's in-progress and sidecar files — a failed attempt can
      // leave a .part behind that would otherwise be sent as a broken "image",
      // and an unmerged .m4a is audio, not a picture.
      if (/\.(part|ytdl|temp)$/i.test(name)) continue;
      const kind = VIDEO_EXT.test(name) ? "video" : IMAGE_EXT.test(name) ? "image" : null;
      if (!kind) continue;
      const key = name.split(".")[0];
      const entry = items.get(key) || {};
      if (!entry[kind]) entry[kind] = name;
      items.set(key, entry);
    }

    const out = [];
    let lastErr = null;
    for (const entry of [...items.values()].slice(0, 10)) {
      const name = entry.video || entry.image;
      const full = path.join(dir, name);
      try {
        const buffer = entry.video ? await mediaUtil.ensurePlayable(full) : await toSendableImage(full);
        if (buffer.length > MAX_BYTES) continue;
        out.push({ buffer, name, isVideo: Boolean(entry.video) });
      } catch (err) {
        lastErr = err;
      }
    }
    if (!out.length) {
      throw failure || lastErr || new Error("Nothing downloadable was found at that link (or it was too large).");
    }
    return out;
  });

  const info = firstInfo(stdout);
  const meta = info ? shapeMeta(info, url) : { title: "Download", uploader: "", description: "" };
  return { files, meta };
}

module.exports = { run, available, info, search, scSearch, scAudio, rank, song, titleOf, audio, video, media, youtubeArgs, YT_LINK, MAX_BYTES, BIN };
