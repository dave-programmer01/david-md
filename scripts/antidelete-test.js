#!/usr/bin/env node
/**
 * Checks what happens when messages are deleted for everyone. Run with
 * `npm run test:antidelete`. Uses throwaway settings and Baileys' own message
 * builder, and never connects to WhatsApp.
 */
process.env.SESSION_ID = process.env.SESSION_ID || "check-only";
const { generateWAMessage } = require("@whiskeysockets/baileys");
const db = require("../src/db");
const store = require("../src/store");
const { handleMessageUpsert } = require("../src/handlers/message");
const { rememberEdit, MAX_REPOSTS } = require("../src/handlers/antidelete");

const GROUP = "120363000000000000@g.us";
const ME = { id: "15550000001:7@s.whatsapp.net", lid: "900000000000001:7@lid" };
const MY_LID = "900000000000001@lid";
const ADMIN = "800000000000002@lid";
const ANN = "800000000000003@lid";

let settings = {};
db.get = async (key) => settings[key] ?? db.DEFAULTS[key] ?? null;
db.group = async () => ({ ...db.GROUP_DEFAULTS });
db.raw = () => ({ get: async (_c, _k, d) => d, set: async () => {}, all: async () => ({}) });

let failures = 0;
const assert = (ok, label, detail = "") => {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "✅" : "❌"} ${label}${!ok ? `  ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
};

let n = 0;
let sent = [];
const sock = {
  user: ME,
  sendMessage: async (jid, content, options = {}) => {
    const id = `SENT${++n}`;
    const full = await generateWAMessage(jid, content, { ...options, userJid: "15550000001@s.whatsapp.net", messageId: id });
    store.ownMessages.set(id, true);
    sent.push({ jid, id, message: full.message, content });
    return full;
  },
};
const log = console.log;
async function receive(key, message) {
  const id = key.id || `IN${++n}`;
  console.log = () => {};
  try {
    await handleMessageUpsert(sock, { type: "notify", messages: [{ key: { remoteJid: GROUP, ...key, id }, message, messageTimestamp: Math.floor(Date.now() / 1000), pushName: "x" }] });
  } finally { console.log = log; }
  return id;
}
const mine = (message) => receive({ fromMe: true, participant: MY_LID }, message);
/** `by` deletes message `id` for everyone; returns what the bot sent because of it. */
async function remove(id, by = ADMIN, author = MY_LID) {
  sent = [];
  await receive({ fromMe: by === MY_LID, participant: by }, { protocolMessage: { type: 0, key: { remoteJid: GROUP, id, fromMe: by === author, participant: author } } });
  return sent;
}
const edit = (id, message, by = { fromMe: true, participant: MY_LID }) => rememberEdit({ key: { remoteJid: GROUP, ...by, id }, update: { message: { editedMessage: { message } } } });
const textIn = (s) => s?.message.extendedTextMessage;

(async () => {
  console.log("\n── My messages come back ─────────────────────\n");
  let out = await remove(await mine({ senderKeyDistributionMessage: { groupId: GROUP }, conversation: "hello all" }));
  assert(out.length === 1 && out[0].jid === GROUP && textIn(out[0])?.text === "hello all", "an admin deletes it, it's sent again", out);
  assert(!textIn(out[0])?.contextInfo?.isForwarded, "without a forwarded label");
  assert(!out[0].message.senderKeyDistributionMessage, "without the original's encryption keys");

  for (const antidelete of [false, "off", "on", "dm"]) {
    settings = { antidelete, ownerNumber: "15550000001" };
    const back = await remove(await mine({ conversation: "always" }));
    assert(back.length === 1 && back[0].jid === GROUP && textIn(back[0])?.text === "always", `the same with .antidelete ${antidelete || "never set"}`, back);
  }
  settings = {};

  let again = await remove(out[0].id);
  assert(textIn(again[0])?.text === "hello all", "the copy comes back too", again);
  let rounds = 2;
  while (again.length && rounds < 50) { again = await remove(again[0].id); rounds += again.length; }
  assert(rounds === MAX_REPOSTS, `a bot deleting on sight stops at ${MAX_REPOSTS}`, String(rounds));

  const once = await mine({ conversation: "once" });
  await remove(once);
  assert(!(await remove(once)).length, "a repeated delete notice doesn't send it twice");

  out = await remove(await mine({ extendedTextMessage: { text: "hey @800000000000003", contextInfo: { mentionedJid: [ANN], stanzaId: "Q1", participant: ANN, quotedMessage: { conversation: "earlier" } } } }));
  const info = textIn(out[0])?.contextInfo;
  assert(info?.mentionedJid?.[0] === ANN && info?.stanzaId === "Q1" && info?.participant === ANN, "mentions and the reply are kept", info);

  const media = { url: "https://mmg.whatsapp.net/x", directPath: "/x", mediaKey: Buffer.alloc(32, 1), mimetype: "image/jpeg" };
  const photo = await mine({ imageMessage: { ...media, caption: "befor" } });
  edit(photo, { imageMessage: { caption: "before" } });
  out = await remove(photo);
  assert(out[0]?.message.imageMessage?.caption === "before" && out[0].message.imageMessage.directPath === "/x", "a photo comes back with its edited caption", out);
  out = await remove(await mine({ audioMessage: { ...media, ptt: true, mimetype: "audio/ogg" } }));
  assert(out[0]?.message.audioMessage?.ptt === true, "a voice note is still a voice note", out);

  const typo = await mine({ conversation: "my password is 123" });
  edit(typo, { conversation: "never mind" });
  out = await remove(typo);
  assert(textIn(out[0])?.text === "never mind", "an edited message comes back as edited", out);

  const real = await mine({ conversation: "what I said" });
  edit(real, { conversation: "what they want me to say" }, { fromMe: false, participant: ANN });
  edit(real, { conversation: "from another chat" }, { fromMe: true, remoteJid: "120363999999999999@g.us" });
  out = await remove(real);
  assert(textIn(out[0])?.text === "what I said", "someone else's fake edit is ignored", out);

  console.log("\n── What stays deleted ────────────────────────\n");
  assert(!(await remove(await mine({ conversation: "oops" }), MY_LID)).length, "one I delete myself");
  assert(!(await remove(await mine({ viewOnceMessageV2: { message: { imageMessage: { ...media, viewOnce: true } } } }))).length, "view-once media");
  assert(!(await remove(await receive({ participant: ANN }, { conversation: "ann" }), ADMIN, ANN)).length, "other people's, with anti-delete off");

  console.log("\n── Everyone else, with anti-delete on ────────\n");
  settings = { antidelete: "on" };
  out = await remove(await receive({ participant: ANN }, { conversation: "ann's" }), ADMIN, ANN);
  const fixed = await receive({ participant: ANN }, { conversation: "tpyo" });
  edit(fixed, { conversation: "typo" }, { fromMe: false, participant: ANN });
  assert((await remove(fixed, ANN, ANN))[0]?.content.text.includes("typo"), "their edits count too");
  assert(out[0]?.content.text.includes("From: @800000000000003") && out[0].content.text.includes("Deleted by: @800000000000002"), "names the author and who really deleted it", out);
  settings = { ownerNumber: "2348012345678" };
  const other = await receive({ participant: ANN, participantAlt: "2348012345678@s.whatsapp.net" }, { conversation: "owner on another phone" });
  out = await remove(other, ADMIN, ANN);
  assert(out[0]?.content.text.includes("owner on another phone"), "an owner on another number is covered too", out);

  console.log(failures ? `\n❌ ${failures} failed\n` : "\n✅ All anti-delete tests passed\n");
  process.exit(failures ? 1 : 0);
})();
