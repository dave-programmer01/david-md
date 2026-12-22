#!/usr/bin/env node
/**
 * Checks that people are recognised whichever ID WhatsApp uses for them — a
 * phone number (@s.whatsapp.net) or a LID (@lid). Run with `npm run test:identity`.
 * Uses throwaway storage and never connects to WhatsApp.
 */
process.env.SESSION_ID = process.env.SESSION_ID || "check-only";
const db = require("../src/db");
const { serialize } = require("../src/lib/serialize");
const { identitiesOf, sameUser, metaCache } = require("../src/lib/ctx");

const GROUP = "120363000000000000@g.us";
const BOT = { id: "15550000001:7@s.whatsapp.net", lid: "900000000000001:7@lid" };
const ANN = { pn: "2348012345678@s.whatsapp.net", lid: "800000000000002@lid" };

let failures = 0;
const assert = (ok, label, detail = "") => {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "✅" : "❌"} ${label}${!ok && detail ? `  ${detail}` : ""}`);
};

const calls = [];
const sock = {
  user: BOT,
  groupMetadata: async () => ({ id: GROUP, subject: "Test", participants: [{ id: ANN.lid, phoneNumber: ANN.pn }] }),
  groupParticipantsUpdate: async (_chat, jids, action) => void calls.push(`${action} ${jids.join()}`),
  sendMessage: async (_chat, content) => void calls.push(`say ${content.text}`),
};
const message = (key) => serialize(sock, { key: { id: "1", ...key }, message: { conversation: "hi" } });

let settings = {};
db.group = async () => settings;
const { handleParticipantsUpdate } = require("../src/handlers/group");
async function event(change, groupSettings) {
  settings = groupSettings;
  calls.length = 0;
  metaCache.delete(GROUP);
  await handleParticipantsUpdate(sock, { id: GROUP, participants: [{ id: ANN.lid, phoneNumber: ANN.pn }], ...change });
  return calls.join(" | ");
}

(async () => {
  console.log("\n── Who sent this ─────────────────────────────\n");
  let ids = message({ remoteJid: GROUP, participant: ANN.lid, participantAlt: ANN.pn }).senderIds;
  assert(ids.includes(ANN.lid) && ids.includes(ANN.pn), "group message carries both IDs", ids);
  ids = message({ remoteJid: ANN.lid, remoteJidAlt: ANN.pn }).senderIds;
  assert(ids.includes(ANN.lid) && ids.includes(ANN.pn), "DM carries both IDs", ids);
  ids = message({ remoteJid: ANN.lid, remoteJidAlt: ANN.pn, fromMe: true }).senderIds;
  assert(!ids.includes(ANN.lid) && !ids.includes(ANN.pn), "my own DM never claims the other person's ID", ids);
  assert(ids.includes("15550000001@s.whatsapp.net") && ids.includes("900000000000001@lid"), "my own DM carries both of mine", ids);
  assert(sameUser(identitiesOf({ id: ANN.lid, phoneNumber: ANN.pn }), [ANN.pn]), "member found by phone in a LID group");

  console.log("\n── Group events ──────────────────────────────\n");
  let out = await event({ action: "add" }, { welcome: true });
  assert(out.includes("Welcome @2348012345678"), "welcome names the phone number", out);
  out = await event({ action: "add" }, { antifake: true, antifakePrefixes: ["234"] });
  assert(!out.includes("remove"), "anti-fake keeps an allowed number", out);
  out = await event({ action: "add" }, { antifake: true, antifakePrefixes: ["44"] });
  assert(out.includes("remove"), "anti-fake removes a disallowed number", out);
  out = await event({ action: "add", participants: [{ id: ANN.lid }] }, { antifake: true, antifakePrefixes: ["234"] });
  assert(!out.includes("remove"), "anti-fake ignores someone whose number is hidden", out);
  out = await event({ action: "promote", author: "900000000000001@lid" }, { antipromote: true });
  assert(!out.includes("demote"), "anti-promote leaves the bot's own promotion alone", out);
  out = await event({ action: "promote", author: "700000000000009@lid" }, { antipromote: true });
  assert(out.includes("demote"), "anti-promote reverses anyone else's", out);

  console.log(failures ? `\n❌ ${failures} check(s) failed\n` : "\n✅ identity checks passed\n");
  process.exit(failures ? 1 : 0);
})();
