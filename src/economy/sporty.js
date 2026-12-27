const core = require("./core");
const { MIN, SPORTS, NICKNAMES } = require("./data");

const { C, money } = core;

/**
 * Sports betting on matches the bot plays itself. Every five minutes there's a
 * new round, the same for every group: bets are open until kick-off, then every
 * match is played at once.
 *
 * Which teams meet, and their odds, follow from the clock. Who wins is only
 * decided at kick-off, so there's nothing to work out in advance.
 */
const ROUND_MS = 5 * MIN;
const PER_SPORT = 4;     // matches of each sport in a round
const HOUSE = 0.05;      // the bookmaker's cut, taken out of the odds
const MIN_CHANCE = 0.2;  // the least chance any team has

const oddsFor = (p) => Math.floor((100 * (1 - HOUSE)) / p); // in hundredths, so payouts stay exact
const payout = (match, bet) => Math.floor((bet.amount * match.odds[bet.side]) / 100);

function fixtures(id) {
  const rnd = core.seeded(`sporty:${id}`);
  return Object.entries(SPORTS).flatMap(([sport, { teams }]) => {
    const pool = Object.entries(teams);
    const draw = () => pool.splice(Math.floor(rnd() * pool.length), 1)[0];
    return Array.from({ length: PER_SPORT }, () => {
      const [[home, h], [away, a]] = [draw(), draw()];
      // Home advantage, and a bit of form so the same two teams aren't always priced the same.
      const edge = h - a + 2 + (rnd() - 0.5) * 8;
      const p = Math.min(1 - MIN_CHANCE, Math.max(MIN_CHANCE, 1 / (1 + Math.exp(-edge / 10))));
      return { sport, teams: [home, away], p, odds: [oddsFor(p), oddsFor(1 - p)] };
    });
  });
}

/** The round that's open for bets. It's only stored once somebody bets on it. */
async function current(tx, now) {
  const id = Math.floor(now / ROUND_MS);
  const rounds = await tx.get(C.WORLD, "sporty");
  return rounds?.[id] || { id, closes: (id + 1) * ROUND_MS, matches: fixtures(id), bets: [] };
}

/** Add a bet to a round. Backing the same team again adds to the first bet. */
async function place(tx, round, bet) {
  const rounds = (await tx.get(C.WORLD, "sporty")) || tx.set(C.WORLD, "sporty", {});
  rounds[round.id] = round;
  const same = round.bets.find((b) => ["user", "chat", "match", "side"].every((k) => b[k] === bet[k]));
  if (same) same.amount += bet.amount;
  else round.bets.push(bet);
  return same || bet;
}

/** Bets a player has on matches that haven't been played yet. */
async function betsOf(tx, userId) {
  return Object.values((await tx.get(C.WORLD, "sporty")) || {}).flatMap((r) => r.bets).filter((b) => b.user === userId);
}

/** Forget a player's bets, for when their account starts over. */
async function forget(tx, userId) {
  for (const r of Object.values((await tx.get(C.WORLD, "sporty")) || {})) r.bets = r.bets.filter((b) => b.user !== userId);
}

const squash = (text) => String(text).toLowerCase().replace(/[^a-z0-9]/g, "");
/** The teams in these matches that `text` could mean: "arsenal", "man utd", "barca". */
function findTeams(text, matches) {
  const t = squash(text);
  const all = matches.flatMap((m, match) => m.teams.map((name, side) => ({ match, side, name })));
  const exact = all.filter((x) => squash(x.name) === t || core.own(NICKNAMES, t) === x.name);
  return exact.length || t.length < 3 ? exact : all.filter((x) => squash(x.name).includes(t));
}

// ── Match day ────────────────────────────────────────────────────────────
// The winner is decided first, by the chance their odds were based on. The
// score is only there to tell the story.
const SCORES = {
  football(winner) {
    if (core.chance(0.2)) {
      const each = core.rand(0, 3);
      const [won, lost] = core.pick([[3, 1], [4, 2], [4, 3], [5, 3], [5, 4]]);
      return { won: each, lost: each, note: ` _(${winner} win ${won}–${lost} on penalties)_` };
    }
    const lost = core.weighted([{ n: 0, weight: 45 }, { n: 1, weight: 35 }, { n: 2, weight: 15 }, { n: 3, weight: 5 }]).n;
    return { won: lost + core.weighted([{ n: 1, weight: 55 }, { n: 2, weight: 28 }, { n: 3, weight: 12 }, { n: 4, weight: 5 }]).n, lost, note: "" };
  },
  basketball() {
    const lost = core.rand(86, 118);
    return { won: lost + core.rand(1, 18), lost, note: "" };
  },
};

function playMatch(m) {
  const side = core.chance(m.p) ? 0 : 1;
  const { won, lost, note } = SCORES[m.sport](m.teams[side]);
  const [home, away] = m.teams.map((name, i) => (i === side ? `*${name}*` : name));
  return { side, text: `${SPORTS[m.sport].emoji} ${home} ${side ? lost : won}–${side ? won : lost} ${away}${note}` };
}

/** Play every round whose betting has closed, pay the winners and tell each chat. */
async function settle(tx, now) {
  const rounds = await tx.get(C.WORLD, "sporty");
  for (const [id, round] of Object.entries(rounds || {})) {
    if (round.closes > now) continue;
    delete rounds[id];
    const results = round.matches.map(playMatch);
    const chats = new Map(); // chat -> { mentions, matches: match -> lines }
    for (const bet of round.bets) {
      const won = results[bet.match].side === bet.side;
      if (!won) await core.toTreasury(tx, bet.amount);
      const user = await tx.get(C.USERS, bet.user);
      if (!user) continue; // opted out before kick-off
      const team = round.matches[bet.match].teams[bet.side];
      const paid = won ? core.give(user, payout(round.matches[bet.match], bet), `Sporty: ${team} won`, { earned: false }) : 0;

      if (!chats.has(bet.chat)) chats.set(bet.chat, { mentions: new Set(), matches: new Map() });
      const { mentions, matches } = chats.get(bet.chat);
      mentions.add(user.jid);
      if (!matches.has(bet.match)) matches.set(bet.match, []);
      const who = `@${core.numberOf(user.jid)}`;
      matches.get(bet.match).push(won
        ? `🎉 ${who} wins *${money(paid)}* _(bet ${money(bet.amount)} on ${team})_`
        : `💸 ${who} loses ${money(bet.amount)} on ${team}`);
    }
    for (const [chat, { mentions, matches }] of chats) {
      const text = [...matches].sort(([a], [b]) => a - b).map(([m, lines]) => [results[m].text, ...lines].join("\n")).join("\n\n");
      tx.after(() => core.notify(chat, `🏁 *FULL TIME!*\n\n${text}`, [...mentions]));
    }
  }
}

module.exports = { ROUND_MS, current, place, betsOf, forget, findTeams, payout, settle };
