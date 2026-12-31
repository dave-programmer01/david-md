const davy = require("../../utils/providers/davy");

/**
 * Davy answers to his name, not to a prefix: the message handler sends anything
 * that starts with "Davy" here, and any reply to him. `.davy` works as well.
 */
module.exports = {
  name: "davy",
  category: "General",
  desc: "Talk to me or tell me what to do. Just start with my name, no prefix",
  usage: "Davy <anything>",
  permission: "public",
  execute: async (ctx) => {
    const prompt = ctx.text.trim();
    // Marked as his, so that replying to it is talking to him.
    const say = (text) => ctx.reply(text, { messageId: davy.messageId(ctx.sock) });
    if (!prompt && !ctx.quoted?.text) {
      return say(
        (ctx.isOwner
          ? `👋 Hey boss! Say my name, then whatever you want:\n\n`
          : `🙄 What do you want, ${ctx.pushName}? Say my name, then spit it out:\n\n`) +
          `*Davy how are you*\n*Davy play something chill*\n*Davy make this a sticker*  _(replying to a photo)_\n*Davy ping*\n\n` +
          `I can chat, or run any command in ${ctx.prefix}menu for you. Reply to me to keep talking, no name needed.`
      );
    }
    const answer = await davy.run(ctx, prompt || "What do you think of this?");
    if (answer) await say(answer);
  },
};
