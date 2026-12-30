#!/usr/bin/env node
/**
 * Plays `.hangman` through the real message handler with a fake socket and
 * throwaway storage. Run with `npm run test:hangman`.
 */
process.env.SESSION_ID = process.env.SESSION_ID || "test-only";
delete process.env.DATABASE_URL;
delete process.env.REDIS_URL; // never the real one

const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");

const S = require("../src/settings");
S.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hangman-test-"));
S.DATABASE_URL = "";
S.REDIS_URL = "";

const db = require("../src/db");
const store = require("../src/store");
const registry = require("../src/lib/registry");
const hangman = require("../src/utils/hangman");
const wcg = require("../src/utils/wcg");
const { handleMessageUpsert } = require("../src/handlers/message");

const GROUP = "111@g.us";
const OTHER = "222@g.us";
const ANN = "2348000000101@s.whatsapp.net";
const BOB = "2348000000102@s.whatsapp.net";

let outbox = [];
const sock = {
  user: { id: "15550000000:1@s.whatsapp.net", lid: "5550@lid" },
  sendMessage: async (jid, content) => {
    outbox.push({ jid, text: content.text || "", mentions: content.mentions || [] });
    return { key: { id: `BOT${outbox.length}` } };
  },
  groupMetadata: async () => ({ subject: "Test", participants: [ANN, BOB].map((id) => ({ id })) }),
};

let seq = 0;
/** Send a message and return what the bot said back ("" for nothing). */
async function say(who, text, { chat = GROUP, id = `MSG${++seq}` } = {}) {
  const before = outbox.length;
  await handleMessageUpsert(sock, {
    type: "notify",
    messages: [{ key: { remoteJid: chat, id, fromMe: false, participant: who }, pushName: "P", messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: text } }],
  });
  return outbox.slice(before).map((m) => m.text).join("\n---\n");
}
const game = (chat = GROUP) => hangman.games.get(chat);
/** Start a game with a chosen word. */
async function begin(word, category = "Animals") {
  await say(ANN, ".hangman");
  Object.assign(game(), { word, category });
}
const has = (text, pattern) => assert.match(text, pattern);

const tests = {
  "every word can be drawn and guessed": async () => {
    const words = Object.values(hangman.WORDS).flat();
    assert.strictEqual(new Set(words).size, words.length, "a word is listed twice");
    for (const w of words) assert.match(w, /^[a-z]{3,}( [a-z]{3,})*$/);
  },

  "the board starts blank, and shows itself again when asked": async () => {
    const out = await say(ANN, ".hangman");
    has(out, /HANGMAN.*💡 \*.+\*\n(❤️){6}.*one letter/s);
    has(out, /```\S/);
    assert.strictEqual((out.match(/_/g) || []).length, game().word.replace(/ /g, "").length);
    const { word } = game();
    has(await say(BOB, ".hangman"), /HANGMAN.*hangman stop/s);
    assert.strictEqual(game().word, word);
    has(await say(BOB, ".hangman stop"), new RegExp(`stopped. It was \\*${word.toUpperCase()}\\*`));
    has(await say(BOB, ".hangman stop"), /no hangman game/);
  },

  "right, wrong and repeated letters": async () => {
    await begin("banana");
    has(await say(ANN, "a"), /Yes, there's \*A\*.*_ A _ A _ A.*(❤️){6}$/s);
    has(await say(BOB, " Z "), /No \*Z\*.*\n O   \|.*(❤️){5}🖤\n🚫 Z$/s);
    has(await say(BOB, "z"), /already been tried/);
    has(await say(BOB, "A"), /already been tried/);
    has(await say(BOB, ".hangman n"), /Yes, there's \*N\*.*_ A N A N A/s);
    assert.strictEqual(game().guessed.size, 3);
    has(await say(BOB, "b"), /@2348000000102 got it!\* The answer was \*BANANA\*.*Play again: \*\.hangman\*/s);
    assert.deepStrictEqual(outbox.at(-1).mentions, [BOB]);
    assert.strictEqual(game(), undefined);
  },

  "six wrong letters and he hangs": async () => {
    await begin("banana");
    for (const l of "zxcvq") has(await say(ANN, l), /^❌/);
    has(await say(ANN, "w"), /Hanged!.* O   \|\n\/\|\\  \|\n\/ \\  \|.*BANANA/s);
    assert.strictEqual(await say(ANN, "b"), "");
  },

  "ordinary chat is left alone, and the answer wins from anyone": async () => {
    await begin("polar bear");
    for (const t of ["hello", "is it a bear?", "ok", "5", "👍", "é", "polar", ".", "a b"]) assert.strictEqual(await say(BOB, t), "", t);
    assert.strictEqual(game().guessed.size, 0);
    has(await say(BOB, ".hangman grizzly"), /It isn't \*grizzly\*/);
    assert.strictEqual(game().guessed.size, 0);
    assert.strictEqual(await say(BOB, "p", { chat: OTHER }), ""); // another chat has no game
    has(await say(ANN, "e"), /_ _ _ _ _ {3}_ E _ _/);
    has(await say(BOB, "Polar Bear!"), /got it!/);
    // Long answers go on two lines instead of wrapping in the middle of a word.
    await begin("vacuum cleaner");
    has(await say(ANN, ".hangman"), /\n_ _ _ _ _ _\n_ _ _ _ _ _ _```/);
    await say(ANN, ".hangman stop");
  },

  "a forgotten game ends, and an old countdown can't end a new one": async () => {
    await begin("banana");
    const old = game();
    outbox = [];
    await hangman.expire(old);
    has(outbox.map((m) => m.text).join(), /hangman is over. It was \*BANANA\*/);
    await begin("giraffe");
    await hangman.expire(old);
    assert.strictEqual(game().word, "giraffe");
    await say(ANN, ".hangman stop");
  },

  "banned people and the bot's own messages don't count as guesses": async () => {
    await begin("banana");
    await db.raw().set(db.BANNED, BOB, true);
    assert.strictEqual(await say(BOB, "a"), "");
    await db.raw().del(db.BANNED, BOB);
    store.ownMessages.set("ECHO", true);
    assert.strictEqual(await say(ANN, "a", { id: "ECHO" }), "");
    assert.strictEqual(game().guessed.size, 0);
  },

  "hangman and word chain don't run in the same chat": async () => {
    has(await say(ANN, ".wcg easy"), /hangman game is running/);
    await say(ANN, ".hangman stop");
    has(await say(ANN, ".wcg easy"), /started a/);
    has(await say(ANN, ".hangman"), /word chain game is running/);
    wcg.cancel(GROUP);
  },

  "a word doesn't come back for a while": async () => {
    const seen = [];
    for (let i = 0; i < 300; i++) {
      await say(ANN, ".hangman");
      assert.ok(!seen.slice(-59).includes(game().word), game().word);
      seen.push(game().word);
      await say(ANN, ".hangman stop");
    }
  },
};

(async () => {
  const { log } = console;
  registry.load();
  await db.init();
  await db.set("mode", "public");
  store.sock = sock;
  log("\n── Hangman ───────────────────────────────────\n");
  let failed = 0;
  for (const [name, run] of Object.entries(tests)) {
    console.log = () => {};
    try {
      await run();
      log(`  ✅ ${name}`);
    } catch (err) {
      failed += 1;
      log(`  ❌ ${name}\n     ${String(err.stack || err).split("\n").slice(0, 12).join("\n     ")}`);
    }
    console.log = log;
  }
  log(failed ? `\n❌ ${failed} failed\n` : "\n✅ All hangman tests passed\n");
  fs.rmSync(S.DATA_DIR, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})();
