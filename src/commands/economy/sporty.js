const define = require("../../economy/define");
const core = require("../../economy/core");
const world = require("../../economy/world");
const sporty = require("../../economy/sporty");
const { SPORTS } = require("../../economy/data");

const { fail, money, parseAmount } = core;

const MIN_BET = 10;
const SPORT_WORDS = { football: "football", soccer: "football", basketball: "basketball", basket: "basketball", nba: "basketball" };

const odds = (match, side) => (match.odds[side] / 100).toFixed(2);

function board(E, round, only) {
  const { p } = E;
  const sections = Object.entries(SPORTS).filter(([id]) => !only || id === only).map(([id, sport]) =>
    `${sport.emoji} *${sport.name}*\n` +
    round.matches.filter((m) => m.sport === id).map((m) => `${m.teams[0]} *${odds(m, 0)}*  🆚  *${odds(m, 1)}* ${m.teams[1]}`).join("\n"));
  const mine = round.bets.filter((b) => b.user === E.me.id).map((b) => {
    const m = round.matches[b.match];
    return `• ${m.teams[b.side]} — ${money(b.amount)} to win ${money(sporty.payout(m, b))}`;
  });
  const example = round.matches.find((m) => !only || m.sport === only).teams[0].toLowerCase();
  return (
    `🎯 *SPORTY*\n⏱️ Kick-off in *${core.dur(round.closes - E.now)}*\n\n${sections.join("\n\n")}\n\n` +
    (mine.length ? `🎟️ *Your bets*\n${mine.join("\n")}\n\n` : "") +
    `Pick who wins: *${p}sporty ${example} 5000*\n` +
    `_The number by a team is what each coin turns into if they win.${only === "basketball" ? "" : " There's always a winner, on penalties if it has to be."}_`
  );
}

/** "man united 5k", "5k man united" and "bet man united 5k" -> the team's words and the amount. */
function read(args) {
  const words = args[0]?.toLowerCase() === "bet" ? args.slice(1) : args;
  const isAmount = (word) => parseAmount(word, 1) !== null;
  if (isAmount(words.at(-1))) return { team: words.slice(0, -1).join(" "), coins: words.at(-1) };
  if (isAmount(words[0])) return { team: words.slice(1).join(" "), coins: words[0] };
  return { team: words.join(" "), coins: null };
}

module.exports = [
  define({
    name: "sporty",
    aliases: ["sportybet", "bet"],
    desc: "Bet on football and basketball matches",
    usage: ".sporty [football|basketball]  |  .sporty <team> <amount>",
    run: async (E) => {
      const { me, tx, now, p } = E;
      const round = await sporty.current(tx, now);
      const sport = core.own(SPORT_WORDS, (E.args[0] || "").toLowerCase());
      if (!E.args.length || (sport && E.args.length === 1)) return board(E, round, sport);

      const { team, coins } = read(E.args);
      if (!team) fail(`🎯 Which team? *${p}sporty <team> ${coins || 5000}*\n\nSee who's playing: *${p}sporty*`);
      const found = sporty.findTeams(team, round.matches);
      if (!found.length) fail(`❌ *${team.slice(0, 30)}* isn't playing in this round. See who is: *${p}sporty*`);
      if (found.length > 1) fail(`🎯 Which one: ${found.map((f) => `*${f.name}*`).join(" or ")}?`);

      const [{ match, side, name }] = found;
      const m = round.matches[match];
      const amount = core.needAmount(coins ?? undefined, me.wallet, `${p}sporty ${name.toLowerCase()} 5000`, "bet");
      if (amount < MIN_BET) fail(`🎯 The smallest bet is *${money(MIN_BET)}*.`);
      core.take(me, amount, `Sporty: bet on ${name}`, { spent: false });
      const first = !round.bets.length;
      const bet = await sporty.place(tx, round, { user: me.id, chat: E.ctx.chat, match, side, amount });
      if (first) tx.after(() => world.wakeIn(round.closes - Date.now() + 500));
      return (
        `🎟️ *Bet placed!* ${E.at(me)} says ${SPORTS[m.sport].emoji} *${name}* will beat ${m.teams[1 - side]}.\n\n` +
        `Bet: *${money(bet.amount)}* at ${odds(m, side)}${bet.amount > amount ? ` _(${money(amount)} added)_` : ""}\n` +
        `If they win you get: *${money(sporty.payout(m, bet))}*\n` +
        `⏱️ Kick-off in *${core.dur(round.closes - now)}*. I'll post the score here.\n👛 ${money(me.wallet)}`
      );
    },
  }),
];
