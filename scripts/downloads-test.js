/**
 * Song downloads when YouTube refuses the server, against a pretend yt-dlp.
 * Nothing here touches the network.
 */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dl-test-"));
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
const LOG = path.join(dir, "calls.log");
const STATE = path.join(dir, "state.json");
const fake = path.join(dir, "yt-dlp");
fs.writeFileSync(fake, `#!${process.execPath}
const fs = require("fs"), path = require("path");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify(args) + "\\n");
const state = JSON.parse(fs.readFileSync(${JSON.stringify(STATE)}, "utf8"));
const last = args[args.length - 1];
const die = (msg, code = 1) => { console.error("ERROR: " + msg); process.exit(code); };
if (last.startsWith("ytsearch")) { console.log(JSON.stringify({ entries: [{ id: "vid", title: "YT hit" }] })); process.exit(0); }
if (last.startsWith("scsearch")) { console.log(JSON.stringify({ entries: state.sc })); process.exit(0); }
const out = args[args.indexOf("-o") + 1];
const save = (title) => {
  fs.writeFileSync(path.join(path.dirname(out), title + ".mp3"), "sound");
  console.log(JSON.stringify({ title, uploader: "someone", duration: 200, webpage_url: last }));
};
if (/youtube/.test(last)) {
  if (state.youtube !== "ok") die(state.youtube);
  save("From YouTube"); process.exit(0);
}
let failed = false;
for (const url of args.filter((a) => a.startsWith("https://sc/"))) {
  if (state.locked.includes(url)) { failed = true; console.error("ERROR: [soundcloud] This video is DRM protected"); continue; }
  if (url.endsWith("/broken")) { failed = true; fs.writeFileSync(path.join(path.dirname(out), "a.m4a.part"), "x"); continue; }
  save(url); process.exit(101);
}
process.exit(failed ? 1 : 0);
`.replace("save(url)", 'save(url.split("/").pop())'), { mode: 0o755 });
process.env.YTDLP_PATH = fake;
delete process.env.YT_COOKIES;

const BOT = "[youtube] vid: Sign in to confirm you’re not a bot.";
const sc = (id, title, uploader, duration, view_count) => ({ id, title, uploader, duration, view_count, url: `https://sc/${id}` });
const set = (state) => { fs.writeFileSync(STATE, JSON.stringify({ youtube: BOT, locked: [], sc: [], ...state })); fs.writeFileSync(LOG, ""); };
const calls = () => fs.readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const youtubeTries = () => calls().filter((a) => /youtube\.com\/watch/.test(a[a.length - 1])).length;
/** A fresh copy of the module, which remembers whether YouTube is refusing us. */
const fresh = () => { delete require.cache[require.resolve("../src/utils/providers/ytdlp")]; return require("../src/utils/providers/ytdlp"); };

const log = console.log;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const AYRA = [
  sc("official", "Rhythm & Blues", "Ayra Starr", 144.07, 555528),
  sc("short", "Rhythm And Blues (By Ayra Starr)", "Zk", 108.9, 9000),
  sc("sped", "Ayra Starr - Rhythm And Blues (sped up)", "x", 120, 90000),
  sc("copy", "Ayra Starr - Rhythm And Blues", "Snowziga", 144.1, 5623),
  sc("preview", "Ayra Starr Rhythm and Blues", "Ayra Starr", 30, 9999999),
];

test("YouTube is used when it works", async () => {
  set({ youtube: "ok", sc: AYRA });
  const got = await fresh().song("rhythm and blues ayra starr");
  assert.equal(got.source, "YouTube");
  assert.equal(got.meta.title, "From YouTube");
});

test("a bot check goes to SoundCloud after two tries, past locked uploads", async () => {
  const y = fresh();
  set({ sc: AYRA, locked: ["https://sc/official"] });
  const got = await y.song("rhythm and blues ayra starr");
  assert.equal(got.source, "SoundCloud");
  assert.equal(got.meta.title, "copy");
  assert.equal(youtubeTries(), 2);
  set({ sc: AYRA });
  await y.song("rhythm and blues ayra starr");
  assert.equal(youtubeTries(), 0, "YouTube is left alone for a while");
  assert.ok(!calls().some((a) => a[a.length - 1].startsWith("ytsearch")));
});

test("other YouTube errors don't count as being refused", async () => {
  const y = fresh();
  set({ youtube: "Video unavailable", sc: [] });
  await assert.rejects(y.song("nothing at all"), /Video unavailable/);
  await assert.rejects(y.song("nothing at all"), /Video unavailable/);
  assert.equal(youtubeTries(), 2, "asked again each time");
});

test("says so when neither has it", async () => {
  set({ sc: [AYRA[0], AYRA[4]], locked: ["https://sc/official"] });
  await assert.rejects(fresh().song("rhythm and blues ayra starr"), /SoundCloud has no copy/);
  set({ sc: [sc("broken", "Song", "x", 100, 1)] });
  await assert.rejects(fresh().song("song"), /SoundCloud has no copy/);
});

test("a refused YouTube link is found by its name", async () => {
  const real = global.fetch;
  global.fetch = async () => ({ ok: true, json: async () => ({ title: "Ayra Starr - Rhythm & Blues (Official Music Video)", author_name: "AyraStarrVEVO" }) });
  try {
    set({ sc: AYRA });
    const y = fresh();
    assert.equal(await y.titleOf("https://youtu.be/x"), "Ayra Starr - Rhythm & Blues");
    assert.equal((await y.song("https://youtu.be/x")).source, "SoundCloud");
    assert.ok(calls().some((a) => a[a.length - 1] === "scsearch20:Ayra Starr - Rhythm & Blues"));
    global.fetch = async () => ({ ok: true, json: async () => ({ title: "Last Last", author_name: "Burna Boy - Topic" }) });
    assert.equal(await y.titleOf("https://youtu.be/x"), "Burna Boy Last Last");
  } finally { global.fetch = real; }
});

test("a refused video explains itself", async () => {
  set({});
  await assert.rejects(fresh().video("https://www.youtube.com/watch?v=vid", 480), /refusing this server[\s\S]*YT_COOKIES/);
});

test("ranking prefers the song itself, unless a version is asked for", async () => {
  const { rank } = fresh();
  const ids = (q, list) => rank(q, list.map((r) => ({ ...r, views: r.view_count }))).map((r) => r.id);
  assert.deepEqual(ids("rhythm and blues ayra starr", AYRA).slice(0, 2), ["official", "copy"]);
  assert.ok(!ids("rhythm and blues ayra starr", AYRA).includes("preview"));
  assert.equal(ids("ayra starr rhythm and blues sped up", AYRA)[0], "sped");
  const burna = [sc("mash", "Rihanna x Burna Boy - Pony x Last Last TIK TOK.mp3", "L", 194, 547867), sc("up", "Last Last - Burna Boy spedup", "sped up x mashups", 140, 109342), sc("plain", "Burna Boy - Last Last - May 2022", "The Afrobeats Hub", 158, 126631)];
  assert.equal(ids("burna boy last last", burna)[0], "plain");
  assert.equal(ids("calm down rema", [sc("a", "Calm Down", "someone", 200, 5e6), sc("b", "Calm Down", "heisrema", 220, 1e6)])[0], "b");
});

test("cookies work as text or a path, privately", async () => {
  const cookies = require("../src/utils/cookies");
  const line = ".youtube.com\tTRUE\t/\tTRUE\t1999999999\tSID\tsecret";
  const file = (value, site = "youtube.com") => { process.env.YT_COOKIES = value; return cookies.file("YT_COOKIES", site); };
  try {
    for (const text of [`# Netscape HTTP Cookie File\n${line}\n`, line.replace(/\t/g, "\\t") + "\\n", line.replace(/\t/g, "    "), `#HttpOnly_${line}`]) {
      const out = file(text);
      assert.match(fs.readFileSync(out, "utf8"), /^# Netscape HTTP Cookie File\n\n(#HttpOnly_)?\.youtube\.com\tTRUE\t\/\tTRUE\t1999999999\tSID\tsecret\n$/);
      assert.equal(fs.statSync(out).mode & 0o777, 0o600);
      assert.equal(file(text), out, "written once");
      fs.rmSync(path.dirname(out), { recursive: true });
    }
    assert.equal(file(STATE), STATE);
    const said = [];
    console.log = (...a) => said.push(a.join(" "));
    assert.equal(file("/no/such/secret-file.txt"), null);
    assert.equal(file(line, "instagram.com"), null);
    console.log = log;
    assert.equal(said.length, 2);
    assert.ok(!said.join().includes("secret"), "never logged");
  } finally { console.log = log; delete process.env.YT_COOKIES; }
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    console.log = () => {};
    try { await fn(); console.log = log; log(`✅ ${name}`); }
    catch (err) { console.log = log; failed++; log(`❌ ${name}\n   ${err.stack}`); }
  }
  log(failed ? `\n${failed} failed` : `\nAll ${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
