const define = require("../../economy/define");
const core = require("../../economy/core");
const registry = require("../../lib/registry");

const { parseAmount, fail, money } = core;

// Bets are play money, and neither side has an edge on a coin flip, which is
// limited only by what's in your wallet. Blackjack has a table limit.
const MIN_BET = 10;
const TABLE_LIMIT = 250_000;
const PAUSE = 5_000; // between bets, so nobody floods the group

/** The stake someone typed. "all" and "half" stop at the limit, if there is one. */
function betFrom(E, token, usage, limit = Infinity) {
  const { me } = E;
  const typed = parseAmount(token);
  if (Number.isFinite(typed) && typed > limit) fail(`🎩 The table limit is *${money(limit)}* a hand.`);
  const bet = Math.min(limit, core.needAmount(token, me.wallet, usage, "bet"));
  if (bet < MIN_BET) fail(`🎩 The smallest bet is *${money(MIN_BET)}*.`);
  return bet;
}

// ── Coin flip ────────────────────────────────────────────────────────────
const SIDES = { heads: "heads", head: "heads", h: "heads", tails: "tails", tail: "tails", t: "tails" };

const flip = define({
  name: "flip",
  aliases: ["coinflip"],
  desc: "Bet on a coin flip — double or nothing",
  usage: ".flip <amount> [heads|tails]",
  run: async (E) => {
    const { me } = E;
    const words = E.args.map((a) => a.toLowerCase());
    const call = SIDES[words.find((w) => core.own(SIDES, w))] || "heads";
    const bet = betFrom(E, words.find((w) => !core.own(SIDES, w)), `${E.p}flip 500`);
    core.cooldown(me, "flip", PAUSE, "The coin is still spinning");

    const won = core.chance(0.5);
    const landed = won ? call : call === "heads" ? "tails" : "heads";
    if (won) core.give(me, bet, "Won a coin flip", { earned: false });
    else {
      core.take(me, bet, "Lost a coin flip", { spent: false });
      await core.toTreasury(E.tx, bet);
    }
    return (
      `🪙 *${landed.toUpperCase()}!* ${E.at(me)} called ${call}.\n\n` +
      (won ? `🎉 You doubled it: *+${money(bet)}*` : `💸 You lost *${money(bet)}*`) +
      `\n👛 ${money(me.wallet)}`
    );
  },
});

// `.flip` has always mirrored images too. An amount is a bet; an image (or the
// old h/v) is an image.
const flipCoin = flip.execute;
flip.execute = (ctx) => {
  const word = ctx.args[0] || "";
  const isBet = parseAmount(word, 1) !== null || parseAmount(ctx.args[1], 1) !== null;
  const isImage = /^(h|v|horizontal|vertical)$/i.test(word) || !!ctx.media();
  return !isBet && isImage ? registry.resolve("mirror").execute(ctx) : flipCoin(ctx);
};

// ── Blackjack ────────────────────────────────────────────────────────────
// The hand lives on the account with its stake already paid, so a restart
// leaves people exactly where they were.
const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
const DECK = ["♠", "♥", "♦", "♣"].flatMap((suit) => RANKS.map((rank) => rank + suit));

const draw = (hand) => core.pick(DECK.filter((card) => !hand.cards.includes(card) && !hand.dealer.includes(card)));

function total(cards) {
  let sum = 0;
  let aces = 0;
  for (const card of cards) {
    const rank = card.slice(0, -1);
    if (rank === "A") aces += 1;
    sum += rank === "A" ? 11 : Number(rank) || 10;
  }
  for (; sum > 21 && aces; aces--) sum -= 10;
  return sum;
}
const natural = (cards) => cards.length === 2 && total(cards) === 21;

const show = (cards) => cards.join("  ");
const canDouble = (me) => me.bj.cards.length === 2 && me.wallet >= me.bj.bet;

function table(E) {
  const { me, p } = E;
  return (
    `🃏 *Blackjack* — ${E.at(me)} bets *${money(me.bj.bet)}*\n\n` +
    `Dealer: ${me.bj.dealer[0]}  🂠\nYou: ${show(me.bj.cards)}  → *${total(me.bj.cards)}*\n\n` +
    `*${p}hit* · *${p}stand*${canDouble(me) ? ` · *${p}double*` : ""}`
  );
}

/** Play out the dealer, pay up, and clear the table. */
async function finish(E) {
  const { me } = E;
  const hand = me.bj;
  delete me.bj;
  const mine = total(hand.cards);
  const bust = mine > 21;
  const blackjack = natural(hand.cards);
  if (!bust && !blackjack) while (total(hand.dealer) < 17) hand.dealer.push(draw(hand));
  const theirs = total(hand.dealer);

  let pays = 0; // what comes back, stake included
  let result;
  if (bust) result = "💥 *Bust!*";
  else if (blackjack && !natural(hand.dealer)) {
    pays = hand.bet + Math.floor(hand.bet * 1.5);
    result = "🎉 *BLACKJACK!* Pays 3 to 2.";
  } else if (natural(hand.dealer) && !blackjack) result = "🎩 *The dealer has blackjack.*";
  else if (theirs > 21 || mine > theirs) {
    pays = hand.bet * 2;
    result = theirs > 21 ? "🎉 *Dealer busts — you win!*" : "🎉 *You win!*";
  } else if (mine === theirs) {
    pays = hand.bet;
    result = "🤝 *Push* — you get your bet back.";
  } else result = "🎩 *Dealer wins.*";

  if (pays) core.give(me, pays, pays === hand.bet ? "Blackjack push" : "Won at blackjack", { earned: false });
  else await core.toTreasury(E.tx, hand.bet);
  const net = pays - hand.bet;
  return (
    `🃏 *Blackjack* — ${E.at(me)}\n\nDealer: ${show(hand.dealer)}  → *${theirs}*\nYou: ${show(hand.cards)}  → *${mine}*\n\n` +
    `${result}${net > 0 ? ` *+${money(net)}*` : net < 0 ? ` *−${money(-net)}*` : ""}\n👛 ${money(me.wallet)}`
  );
}

const MOVES = {
  hit: async (E) => {
    E.me.bj.cards.push(draw(E.me.bj));
    // 21 can't be improved on, so there's nothing left to ask.
    return total(E.me.bj.cards) >= 21 ? finish(E) : table(E);
  },
  stand: finish,
  double: async (E) => {
    const { me } = E;
    if (me.bj.cards.length !== 2) fail(`❌ You can only double on your first two cards. *${E.p}hit* or *${E.p}stand*?`);
    core.take(me, me.bj.bet, "Doubled at blackjack", { spent: false });
    me.bj.bet *= 2;
    me.bj.cards.push(draw(me.bj));
    return finish(E);
  },
};

function play(E, move) {
  if (!E.me.bj) fail(`🃏 You're not in a hand. Start one with *${E.p}bj 500*`);
  return MOVES[move](E);
}

const moveCommand = (name, desc) => define({ name, desc, usage: `.${name}`, run: (E) => play(E, name) });

module.exports = [
  define({
    name: "blackjack",
    aliases: ["bj"],
    desc: "Play a hand of blackjack against the dealer",
    usage: ".bj <amount>, then .hit, .stand or .double",
    run: async (E) => {
      const { me } = E;
      const move = (E.args[0] || "").toLowerCase();
      if (core.own(MOVES, move)) return play(E, move);
      if (me.bj) return `🃏 You're still in a hand:\n\n${table(E)}`;
      if (!move) {
        return (
          `🃏 *Blackjack*\n\n*${E.p}bj <amount>* — bet and get two cards\n*${E.p}hit* — take another\n*${E.p}stand* — stop there\n` +
          `*${E.p}double* — double your bet for exactly one more\n\n` +
          `Closest to 21 wins, over 21 loses. The dealer stops at 17.\n_A win doubles your bet; blackjack pays 3 to 2. Limit ${money(TABLE_LIMIT)}._`
        );
      }
      const bet = betFrom(E, move, `${E.p}bj 500`, TABLE_LIMIT);
      core.cooldown(me, "bj", PAUSE, "The dealer is shuffling");
      core.take(me, bet, "Blackjack bet", { spent: false });
      const hand = { bet, cards: [], dealer: [] };
      for (const side of [hand.cards, hand.dealer, hand.cards, hand.dealer]) side.push(draw(hand));
      me.bj = hand;
      return natural(hand.cards) || natural(hand.dealer) ? finish(E) : table(E);
    },
  }),
  moveCommand("hit", "Take another card in your blackjack hand"),
  moveCommand("stand", "Keep your blackjack hand and let the dealer play"),
  moveCommand("double", "Double your blackjack bet for one last card"),
  flip,
];
