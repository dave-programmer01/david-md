const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const cookies = require("./cookies");

const APP_ROOT = path.join(__dirname, "..", "..");

/**
 * Boot-time probe of the YouTube download toolchain.
 *
 * A `.play` failure is one of several very different problems — yt-dlp missing
 * or old, no JS runtime, YouTube refusing the server — and from a chat error
 * alone they look identical. Printing what's actually present at startup turns
 * "downloads don't work" into a one-line answer.
 */
function has(name, envVar) {
  if (envVar && process.env[envVar] && fs.existsSync(process.env[envVar])) return process.env[envVar];
  const beside = path.join(APP_ROOT, name);
  if (fs.existsSync(beside)) return beside;
  return null; // may still be on PATH — resolved by the check below
}

function version(bin, args = ["--version"]) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: 8000 }, (err, stdout) => {
      resolve(err ? null : String(stdout).trim().split("\n")[0]);
    });
  });
}

async function reportYouTubeSupport() {
  const ytBin = has("yt-dlp", "YTDLP_PATH") || "yt-dlp";
  const denoBin = has("deno", "DENO_PATH") || "deno";
  const potScript = process.env.BGUTIL_POT_SCRIPT;

  const [yt, deno] = await Promise.all([version(ytBin), version(denoBin)]);
  const pot = potScript && fs.existsSync(potScript);

  const jar = cookies.file("YT_COOKIES", "youtube.com");

  const tick = (ok) => (ok ? "✓" : "✗");
  console.log(
    `🎵 Downloads: yt-dlp ${yt || "✗"}  deno ${tick(deno)}  tokens ${tick(pot)}  YouTube cookies ${tick(jar)}` +
      (yt ? "" : "  — no downloads: install yt-dlp") +
      (yt && !deno ? "  — YouTube may not work: no JS runtime" : "") +
      (yt && deno && !jar ? "  — if YouTube refuses this server, songs come from SoundCloud" : "")
  );

  keepFresh(ytBin);
  return { yt: !!yt, deno: !!deno, pot: !!pot, cookies: !!jar };
}

/**
 * Update yt-dlp now and once a day. Sites break its extractors every few weeks,
 * and a stale copy is the usual cause of "it worked before". Only the Docker
 * image asks for this (YTDLP_AUTO_UPDATE): elsewhere yt-dlp isn't ours to change.
 */
let updating = null;
function keepFresh(ytBin) {
  if (updating || process.env.YTDLP_AUTO_UPDATE !== "1") return;
  const update = () =>
    execFile(ytBin, ["--update-to", "nightly"], { timeout: 120_000 }, (err, stdout, stderr) => {
      const said = `${stdout}\n${stderr}`;
      const now = said.match(/Updated yt-dlp to (\S+)/)?.[1];
      if (now) console.log(`🎵 yt-dlp updated to ${now}`);
      else if (err) console.log(`⚠️  yt-dlp didn't update: ${said.trim().split("\n").pop().slice(0, 150) || err.message}`);
    });
  update();
  updating = setInterval(update, 24 * 3600_000);
  updating.unref();
}

module.exports = { reportYouTubeSupport };
