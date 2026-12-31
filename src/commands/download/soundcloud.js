const ytdlp = require("../../utils/providers/ytdlp");

const SC_URL = /https?:\/\/(?:on\.)?soundcloud\.com\/\S+/i;

const clock = (seconds) => {
  if (!seconds) return "";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
};

module.exports = {
  name: "soundcloud",
  aliases: ["sc", "scdl"],
  category: "Download",
  desc: "Download a song from SoundCloud",
  usage: ".soundcloud <song name or SoundCloud link>",
  permission: "public",
  execute: async (ctx) => {
    const input = (ctx.text || ctx.quoted?.text || "").trim();
    if (!input) {
      return ctx.reply(
        `*Usage:* ${ctx.prefix}soundcloud <song or link>\n\n` +
          `${ctx.prefix}soundcloud lofi chill beats\n` +
          `${ctx.prefix}soundcloud https://soundcloud.com/artist/track`
      );
    }

    // A direct SoundCloud link downloads straight off; anything else is a
    // search, and the best match that isn't locked is what gets sent.
    const url = input.match(SC_URL)?.[0];
    await ctx.reply(url ? "⏳ Downloading…" : "🔎 Searching SoundCloud…");

    // Oversize is caught in there with a friendly message the handler
    // surfaces, so there's nothing to guard here.
    const found = url ? await ytdlp.audio(url) : await ytdlp.scAudio(input);
    if (!found) return ctx.reply(`❌ Nothing on SoundCloud that can be downloaded for *${input}*.`);
    const { buffer, meta } = found;

    return ctx.reply({
      audio: buffer,
      mimetype: "audio/mpeg",
      fileName: `${meta.title}.mp3`,
      contextInfo: {
        externalAdReply: {
          title: String(meta.title).slice(0, 60),
          body: `${meta.uploader}${meta.duration ? ` · ${clock(meta.duration)}` : ""} · SoundCloud`,
          mediaType: 2,
          thumbnailUrl: meta.thumbnail || undefined,
          sourceUrl: meta.url,
        },
      },
    });
  },
};
