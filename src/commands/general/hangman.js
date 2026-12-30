const store = require("../../store");
const hangman = require("../../utils/hangman");

module.exports = {
  name: "hangman",
  aliases: ["hang"],
  category: "General",
  desc: "Guess the word together before the man is hanged",
  usage: ".hangman  |  .hangman stop",
  permission: "public",
  // A guess is answered straight away, so reactions would only add noise.
  react: false,
  execute: async (ctx) => {
    const { chat, prefix, text } = ctx;

    if (/^(stop|cancel|end)$/i.test(text)) {
      const game = hangman.stop(chat);
      return ctx.reply(game ? `🛑 Hangman stopped. It was *${game.word.toUpperCase()}*.` : "There's no hangman game running here.");
    }

    const running = hangman.games.get(chat);
    if (running) {
      if (!text) return ctx.reply(`🪢 *HANGMAN*\n\n${hangman.board(running)}\n\nSend a letter, or *${prefix}hangman stop* to give up.`);
      const answer = hangman.guess(chat, text, ctx.sender);
      return ctx.reply(answer || `❌ It isn't *${text.slice(0, 40)}*. Keep going!`);
    }

    if (store.wcg.has(chat)) return ctx.reply(`❌ A word chain game is running here. Finish it first, or *${prefix}wcg cancel*.`);
    const game = hangman.start(chat, prefix);
    return ctx.reply(
      `🪢 *HANGMAN*\n\n${hangman.board(game)}\n\n` +
        `Everyone can play: just send *one letter*.\n` +
        `Know the answer? Send the whole thing. I only react to the right one, so trying is free. But ${hangman.LIVES} wrong letters and he hangs!`
    );
  },
};
