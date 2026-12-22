const define = require("../../economy/define");
const core = require("../../economy/core");
const world = require("../../economy/world");
const { HOUR, DAY } = require("../../economy/data");

const { fail, money } = core;

const bankCap = (u) => 25_000 + (core.level(u) - 1) * 20_000;
const loanLimit = (u) => Math.round((((u.credit - 300) / 550) * (10_000 + core.level(u) * 5_000)) / 100) * 100;
const loanFee = (now) => 0.12 * world.weatherAt(now).interest;

function creditRating(score) {
  if (score >= 800) return "Excellent 🌟";
  if (score >= 740) return "Very good";
  if (score >= 670) return "Good";
  if (score >= 580) return "Fair";
  return "Poor";
}

module.exports = [
  define({
    name: "bank",
    desc: "Your bank account at a glance",
    usage: ".bank",
    run: async (E) => {
      const { me } = E;
      const rate = await world.bankRate(E.tx, me, E.now);
      return (
        `🏦 *${me.username}'s bank*\n\n` +
        `👛 Wallet   : *${money(me.wallet)}*\n` +
        `🏦 Bank     : *${money(me.bank)}* / ${money(bankCap(me))}\n` +
        `📈 Interest : ${money(me.interest)} waiting _(${(rate * 100).toFixed(2)}% a day)_\n` +
        `💳 Credit   : ${me.credit} — ${creditRating(me.credit)}\n` +
        `📄 Loan     : ${me.loan ? `*${money(me.loan.owed)}* due in ${core.dur(me.loan.due - E.now)}` : "none"}\n\n` +
        `_Bank money is safe from .steal and .mug. Space grows as you level up._`
      );
    },
  }),

  define({
    name: "deposit",
    aliases: ["dep", "personaldeposit"],
    desc: "Move coins from your wallet to the bank",
    usage: ".deposit <amount|half|all>",
    run: async (E) => {
      const { me } = E;
      const space = Math.max(0, bankCap(me) - me.bank);
      let amount = needAmountFrom(E, me.wallet, "deposit");
      if (!space) fail(`🏦 Your bank is full (${money(bankCap(me))}). Level up for more space.`);
      const capped = amount > space;
      if (capped) amount = space;
      me.wallet -= amount;
      me.bank += amount;
      core.log(me, 0, `Deposited ${money(amount)}`);
      core.quest(E, me, "deposit", amount);
      return `✅ Deposited *${money(amount)}*${capped ? " — that fills your bank" : ""}.\n👛 ${money(me.wallet)}  ·  🏦 ${money(me.bank)}`;
    },
  }),

  define({
    name: "withdraw",
    aliases: ["wd", "personalwithdraw"],
    desc: "Move coins from the bank to your wallet",
    usage: ".withdraw <amount|half|all>",
    run: async (E) => {
      const { me } = E;
      const amount = needAmountFrom(E, me.bank, "withdraw");
      me.bank -= amount;
      me.wallet += amount;
      core.log(me, 0, `Withdrew ${money(amount)}`);
      return `✅ Withdrew *${money(amount)}*.\n👛 ${money(me.wallet)}  ·  🏦 ${money(me.bank)}`;
    },
  }),

  define({
    name: "give",
    aliases: ["pay"],
    desc: "Send coins to another player (2% fee)",
    usage: ".give @user <amount>",
    run: async (E) => {
      const { me } = E;
      const { user, rest } = await core.needOther(E, `${E.p}give @user 500`);
      const amount = core.needAmount(rest[0], me.wallet, `${E.p}give @user 500`, "give");
      const fee = Math.max(1, Math.ceil(amount * 0.02));
      if (amount <= fee) fail("❌ That's too small to send.");
      core.take(me, amount, `Sent to ${user.username}`, { spent: false });
      core.give(user, amount - fee, `From ${me.username}`, { earned: false });
      await core.toTreasury(E.tx, fee);
      core.quest(E, me, "give");
      return `💸 ${E.at(me)} sent ${E.at(user)} *${money(amount - fee)}*\n_Fee: ${money(fee)} (2%)_`;
    },
  }),

  define({
    name: "loan",
    desc: "Borrow from the bank",
    usage: ".loan <amount>",
    run: async (E) => {
      const { me } = E;
      if (me.loan) {
        return `📄 You owe *${money(me.loan.owed)}*, due in *${core.dur(me.loan.due - E.now)}*.\nPay it back with *${E.p}repay all* before borrowing again.`;
      }
      const limit = loanLimit(me);
      const fee = loanFee(E.now);
      if (!E.args[0]) {
        return (
          `📄 *Loans*\n\nYou can borrow up to *${money(limit)}*.\nFee: *${(fee * 100).toFixed(1)}%* · due in 7 days.\n\n` +
          `*${E.p}loan <amount>*\n_Late loans are taken from your wallet and bank automatically, with a 10% penalty and a credit hit._`
        );
      }
      const amount = core.parseAmount(E.args[0], limit);
      if (amount === null) fail(`How much? e.g. *${E.p}loan 5000*`);
      if (amount > limit) fail(`❌ The most the bank will lend you is *${money(limit)}*. Improve your *${E.p}credit* or level up.`);
      if (amount < 100) fail(`❌ The smallest loan is ${money(100)}.`);
      me.loan = { principal: amount, owed: Math.ceil(amount * (1 + fee)), at: E.now, due: E.now + 7 * DAY };
      core.give(me, amount, "Loan", { earned: false });
      return `✅ *${money(amount)}* is in your wallet.\nRepay *${money(me.loan.owed)}* within 7 days: *${E.p}repay all*`;
    },
  }),

  define({
    name: "repay",
    desc: "Pay back your loan",
    usage: ".repay <amount|all>",
    run: async (E) => {
      const { me } = E;
      if (!me.loan) return "✅ You don't owe the bank anything.";
      const max = Math.min(me.loan.owed, me.wallet);
      const amount = core.needAmount(E.args[0] || "all", max, `${E.p}repay all`, "repay");
      core.take(me, amount, "Loan repayment", { spent: false });
      me.loan.owed -= amount;
      if (me.loan.owed > 0) return `✅ Paid *${money(amount)}*. Still owed: *${money(me.loan.owed)}*, due in ${core.dur(me.loan.due - E.now)}.`;
      // A loan paid straight back proves nothing, so it barely moves the score.
      const gain = E.now - me.loan.at >= 12 * HOUR ? 25 : 5;
      me.credit = Math.min(850, me.credit + gain);
      me.loansRepaid += 1;
      me.loan = null;
      return `🎉 Loan fully repaid! Credit score +${gain} → *${me.credit}*.`;
    },
  }),

  define({
    name: "credit",
    desc: "Your credit score and borrowing limit",
    usage: ".credit",
    run: async (E) => {
      const { me } = E;
      return (
        `💳 *Credit score: ${me.credit}* — ${creditRating(me.credit)}\n${core.bar(me.credit - 300, 550, 12)}\n\n` +
        `Loans repaid : ${me.loansRepaid}\nLate payments: ${me.loansLate}\nLoan limit   : *${money(loanLimit(me))}*\n\n` +
        `_On-time repayments raise it; late ones cost 40 points._`
      );
    },
  }),

  define({
    name: "statement",
    aliases: ["transactions"],
    desc: "Your latest transactions",
    usage: ".statement",
    run: async (E) => {
      const { me } = E;
      if (!me.ledger.length) return "🧾 Nothing here yet.";
      const lines = me.ledger.slice(0, 15).map((l) =>
        `${l.a > 0 ? "🟢" : l.a < 0 ? "🔴" : "🔁"} ${l.a ? `${l.a > 0 ? "+" : "−"}${money(Math.abs(l.a))} ` : ""}${l.n} _${core.ago(l.t)}_`);
      return (
        `🧾 *${me.username}'s statement*\n\n${lines.join("\n")}\n\n` +
        `Earned all time: ${money(me.stats.earned)}\nSpent all time: ${money(me.stats.spent)}`
      );
    },
  }),

  define({
    name: "interest",
    desc: "Collect the interest on your bank balance",
    usage: ".interest",
    run: async (E) => {
      const { me } = E;
      const rate = await world.bankRate(E.tx, me, E.now);
      const ready = Math.floor(me.interest);
      if (ready < 1) {
        return `📈 No interest to collect yet.\nYour bank earns *${(rate * 100).toFixed(2)}%* a day — about *${money(me.bank * rate)}* on ${money(me.bank)}.`;
      }
      me.interest -= ready;
      core.give(me, ready, "Bank interest");
      return `📈 Collected *${money(ready)}* in interest.\nCurrent rate: ${(rate * 100).toFixed(2)}% a day.`;
    },
  }),
];

function needAmountFrom(E, max, verb) {
  return core.needAmount(E.args[0], max, `${E.p}${verb} 500`, verb);
}
