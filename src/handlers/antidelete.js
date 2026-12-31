const db = require("../db");
const store = require("../store");
const { isOwnerMessage, sameUser } = require("../lib/ctx");
const { unwrap, typeOf, textOf } = require("../lib/serialize");

const numberOf = (jid) => String(jid || "").split("@")[0].split(":")[0];

const MEDIA_KEYS = {
  imageMessage: "image",
  videoMessage: "video",
  audioMessage: "audio",
  stickerMessage: "sticker",
  documentMessage: "document",
};

// What can be sent again as it was. View-once media is left out on purpose:
// putting it back would turn it into something everyone can keep.
const RESENDABLE = new Set([
  "conversation", "extendedTextMessage", ...Object.keys(MEDIA_KEYS), "ptvMessage",
  "locationMessage", "contactMessage", "contactsArrayMessage",
]);

// Each repost needs someone to delete the last one, so people can't make this
// run away. Another bot that deletes on sight could.
const MAX_REPOSTS = 10;

/** Keep a copy of a message in case it gets deleted. */
async function remember(sock, m) {
  store.messageCache.set(m.id, m);
  if (!m.isGroup || m.isViewOnce || !RESENDABLE.has(m.type) || store.ownMessages.has(m.id)) return;
  if (await isOwnerMessage(sock, m)) store.myMessages.set(m.id, m);
}

/**
 * Someone edited a message: what comes back should be what it says now. `key`
 * is the editor's. Nothing before this checks that they wrote the original, and
 * without that anyone could have the bot repost their words as the owner's.
 */
function rememberEdit({ key, update }) {
  const edited = update?.message?.editedMessage?.message;
  if (!edited) return;
  const message = unwrap(edited);
  const body = textOf(message, typeOf(message));
  for (const cache of [store.messageCache, store.myMessages]) {
    const m = cache.get(key?.id);
    if (!m || !body || key.remoteJid !== m.chat) continue;
    const sameAuthor = m.fromMe ? key.fromMe : !key.fromMe && (!m.isGroup || sameUser([key.participant, key.participantAlt], m.senderIds));
    if (!sameAuthor) continue;
    const isMedia = !!MEDIA_KEYS[m.type];
    const type = isMedia ? m.type : "extendedTextMessage";
    const content = isMedia ? { ...m.message[type], caption: body } : { text: body };
    m.type = type;
    m.body = body;
    m.message = { [type]: content };
    m.raw = { ...m.raw, message: m.message };
  }
}

/**
 * Put back one of the owner's messages. The bot is on the owner's own account,
 * so it's sent as it was and reads as theirs, minus the original's place in the
 * chat. The new copy is remembered too: deleting that one brings it back again.
 */
async function resend(sock, original) {
  const reposts = (original.reposts || 0) + 1;
  if (reposts > MAX_REPOSTS) return;
  // Only the content itself: the envelope can carry the group's encryption keys.
  const message = { [original.type]: original.message[original.type] };
  try {
    const sent = await sock.sendMessage(
      original.chat,
      { forward: { key: original.key, message }, mentions: original.mentions },
      original.quoted ? { quoted: original.quoted.raw } : {}
    );
    if (sent?.key?.id) store.myMessages.set(sent.key.id, { ...original, id: sent.key.id, key: sent.key, reposts });
  } catch (err) {
    console.error("couldn't put back a deleted message:", err.message);
  }
}

/**
 * A revoke ("delete for everyone") arrives as a protocolMessage of type 0
 * pointing at the id of the original. We keep recent messages in an LRU, so
 * if the original is still there we can repost it.
 *
 * Returns true if the message was a revoke (and so should not be routed).
 */
async function maybeHandleRevoke(sock, m) {
  if (m.type !== "protocolMessage") return false;
  const proto = m.message?.protocolMessage;
  if (!proto || proto.type !== 0) return false;

  const mine = store.myMessages.get(proto.key?.id);
  if (mine) {
    store.myMessages.delete(proto.key.id);
    // The owner can still delete their own messages.
    const wanted = mine.chat === m.chat && !(await isOwnerMessage(sock, m)) && (await db.get("keepMine"));
    if (wanted && mine.fromMe) {
      await resend(sock, mine);
      return true;
    }
    // Written from another number than the bot's: it can only be quoted.
    if (wanted) {
      await repost(sock, m, mine, m.chat);
      return true;
    }
  }

  const setting = await db.get("antidelete");
  if (!setting || setting === "off") return true;

  const original = store.messageCache.get(proto.key?.id);
  if (!original || original.fromMe) return true;

  // "dm" sends recovered messages privately to the owner instead of putting
  // them back in the chat, which is less confrontational in groups.
  let destination = m.chat;
  if (setting === "dm" || setting === "owner") {
    const owner = String(await db.get("ownerNumber")).replace(/[^0-9]/g, "");
    if (!owner) return true;
    destination = `${owner}@s.whatsapp.net`;
  }

  await repost(sock, m, original, destination);
  return true;
}

/** Post a copy of `original`, saying who wrote it and who deleted it (the sender of `m`). */
async function repost(sock, m, original, destination) {
  const deleter = m.sender;
  const header =
    `🗑️ *Deleted message recovered*\n` +
    `• From: @${numberOf(original.sender)}\n` +
    `• Deleted by: @${numberOf(deleter)}\n` +
    (destination !== m.chat && original.isGroup ? `• Chat: ${original.chat}\n` : "");
  const mentions = [original.sender, deleter];

  try {
    const mediaKey = MEDIA_KEYS[original.type];
    if (mediaKey) {
      const { downloadMediaMessage } = require("@whiskeysockets/baileys");
      const buffer = await downloadMediaMessage(original.raw, "buffer", {});
      const payload = { [mediaKey]: buffer, mentions };
      if (mediaKey === "document") {
        payload.mimetype = original.message.documentMessage?.mimetype || "application/octet-stream";
        payload.fileName = original.message.documentMessage?.fileName || "file";
      }
      if (mediaKey !== "sticker") payload.caption = header + (original.body ? `\n${original.body}` : "");
      await sock.sendMessage(destination, payload);
      if (mediaKey === "sticker") await sock.sendMessage(destination, { text: header, mentions });
    } else {
      await sock.sendMessage(destination, { text: `${header}\n${original.body || "(no text)"}`, mentions });
    }
  } catch (err) {
    console.error("antidelete failed:", err.message);
  }
}

module.exports = { maybeHandleRevoke, remember, rememberEdit, MAX_REPOSTS };
