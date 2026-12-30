const store = require("../store");
const { numberOf } = require("../lib/ctx");
const WORDS = require("./hangman-words");

/**
 * Hangman for a whole chat: everyone works on the same word, and guesses are
 * plain messages. One letter is a guess. Any other message only counts if it is
 * the answer, so ordinary chatter during a game never costs anybody a life.
 */
const LIVES = 6;
const IDLE_MS = 3 * 60_000; // a forgotten game mustn't go on reading people's messages
const WIDTH = 25;           // characters that fit on one line of a phone
const REMEMBER = 60;        // how many past words a chat won't see again

const games = store.hangman; // Map<chatJid, game>
const recent = new Map();    // chatJid -> words it has just had

const squash = (text) => String(text || "").toLowerCase().replace(/[^a-z]/g, "");

function pickWord(chat) {
  const seen = recent.get(chat) || [];
  const fresh = Object.entries(WORDS).flatMap(([category, words]) => words.map((word) => ({ category, word }))).filter((w) => !seen.includes(w.word));
  const chosen = fresh[Math.floor(Math.random() * fresh.length)];
  recent.set(chat, [chosen.word, ...seen].slice(0, REMEMBER));
  return chosen;
}

const wrong = (game) => [...game.guessed].filter((l) => !game.word.includes(l));
const solved = (game) => [...squash(game.word)].every((l) => game.guessed.has(l));

function drawing(misses) {
  const part = (n, shape) => (misses >= n ? shape : " ");
  return [
    "-+---+", // not a space first: WhatsApp can drop the formatting
    " |   |",
    ` ${part(1, "O")}   |`,
    `${part(3, "/")}${part(2, "|")}${part(4, "\\")}  |`,
    `${part(5, "/")} ${part(6, "\\")}  |`,
    "     |",
    "=======",
  ].join("\n");
}

function board(game) {
  const misses = wrong(game);
  // In a code block, or WhatsApp would read the blanks as italics.
  const words = game.word.split(" ").map((w) => [...w].map((l) => (game.guessed.has(l) ? l.toUpperCase() : "_")).join(" "));
  const line = words.join("   ");
  const word = line.length > WIDTH ? words.join("\n") : line;
  return (
    `\`\`\`${drawing(misses.length)}\n\n${word}\`\`\`\n\n` +
    `💡 *${game.category}*\n${"❤️".repeat(LIVES - misses.length)}${"🖤".repeat(misses.length)}` +
    (misses.length ? `\n🚫 ${misses.map((l) => l.toUpperCase()).join(" ")}` : "")
  );
}

function end(game) {
  clearTimeout(game.timer);
  games.delete(game.chat);
}

/** Start (or restart) the countdown to giving up on a game nobody is playing. */
function touch(game) {
  clearTimeout(game.timer);
  game.timer = setTimeout(() => expire(game), IDLE_MS);
  if (game.timer.unref) game.timer.unref();
}

async function expire(game) {
  if (games.get(game.chat) !== game) return;
  end(game);
  if (!store.sock) return;
  const text = `⏰ Nobody has guessed for a while, so hangman is over. It was *${game.word.toUpperCase()}*.`;
  await store.sock.sendMessage(game.chat, { text }).catch((err) => console.error("hangman failed:", err.message));
}

function start(chat, prefix) {
  const game = { chat, prefix, ...pickWord(chat), guessed: new Set(), timer: null };
  games.set(chat, game);
  touch(game);
  return game;
}

/** Give up on the game in this chat. Returns it, or null if there wasn't one. */
function stop(chat) {
  const game = games.get(chat);
  if (!game) return null;
  end(game);
  return game;
}

/**
 * Play a guess. Returns what to say, or null if the text wasn't a guess at all:
 * no game here, or a message that is neither one letter nor the answer.
 */
function guess(chat, text, jid) {
  const game = games.get(chat);
  if (!game) return null;
  const said = String(text || "").trim().toLowerCase();
  const again = `\n\nPlay again: *${game.prefix}hangman*`;
  const win = () => {
    end(game);
    return { text: `🎉 *@${numberOf(jid)} got it!* The answer was *${game.word.toUpperCase()}*.${again}`, mentions: [jid] };
  };

  if (squash(said) === squash(game.word)) return win();
  if (!/^[a-z]$/.test(said)) return null;

  const letter = said.toUpperCase();
  if (game.guessed.has(said)) return { text: `🔁 *${letter}* has already been tried.` };
  game.guessed.add(said);
  touch(game);

  if (game.word.includes(said)) return solved(game) ? win() : { text: `✅ Yes, there's *${letter}*!\n\n${board(game)}` };
  if (wrong(game).length < LIVES) return { text: `❌ No *${letter}*.\n\n${board(game)}` };
  end(game);
  return { text: `💀 *Hanged!* No *${letter}* either.\n\n\`\`\`${drawing(LIVES)}\`\`\`\n\nThe answer was *${game.word.toUpperCase()}*.${again}` };
}

module.exports = { LIVES, WORDS, games, start, stop, guess, board, expire };
