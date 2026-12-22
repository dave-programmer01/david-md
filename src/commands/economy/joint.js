const define = require("../../economy/define");
const core = require("../../economy/core");
const world = require("../../economy/world");
const social = require("../../economy/social");
const pending = require("../../economy/pending");
const joint = require("../../economy/joint");

const { C, fail, money } = core;

module.exports = [
  define({
    name: "jointdeposit",
    desc: "Put coins in your joint account",
    usage: ".jointdeposit <amount>",
    run: async (E) => {
      const { c } = await joint.need(E);
      const amount = core.needAmount(E.args[0], E.me.wallet, `${E.p}jointdeposit 1000`, "deposit");
      core.take(E.me, amount, "To the joint account", { spent: false });
      c.joint += amount;
      social.jointLog(c, amount, `${E.me.username} deposited`);
      return `💞 Deposited *${money(amount)}*. Joint balance: *${money(c.joint)}*`;
    },
  }),

  define({
    name: "jointwithdraw",
    desc: "Take coins out of your joint account",
    usage: ".jointwithdraw <amount>",
    run: async (E) => {
      const { c } = await joint.need(E);
      const amount = core.needAmount(E.args[0], c.joint, `${E.p}jointwithdraw 1000`, "withdraw");
      return joint.request(E, { type: "withdraw", amount });
    },
  }),

  define({
    name: "jointbalance",
    aliases: ["joint"],
    desc: "Your joint account",
    usage: ".jointbalance",
    run: async (E) => {
      const { c, partner } = await joint.need(E);
      const recent = c.ledger.slice(0, 6).map((l) => `${l.a >= 0 ? "🟢 +" : "🔴 −"}${money(Math.abs(l.a))} ${l.n} _${core.ago(l.t)}_`);
      return (
        `💞 *Joint account*\n_${E.me.username} & ${partner.username}_\n\nBalance: *${money(c.joint)}*\n` +
        `Without asking: ${money(c.limit)} a day each _(you've used ${money(joint.usedToday(c, E.me.id, E.now))})_` +
        (c.pending ? `\n\n🔐 Waiting: ${joint.describe(c.pending)}\n*${E.p}approve* or *${E.p}deny*` : "") +
        (recent.length ? `\n\n${recent.join("\n")}` : "")
      );
    },
  }),

  define({
    name: "jointpay",
    desc: "Pay someone from your joint account",
    usage: ".jointpay @user <amount>",
    run: async (E) => {
      const { c } = await joint.need(E);
      const { user, rest } = await core.needOther(E, `${E.p}jointpay @user 500`);
      const amount = core.needAmount(rest[0], c.joint, `${E.p}jointpay @user 500`, "pay");
      if (amount < 2) fail("❌ That's too small to send.");
      return joint.request(E, { type: "pay", amount, to: user.id, toName: user.username });
    },
  }),

  define({
    name: "jointsettings",
    desc: "Daily limit before you both have to approve",
    usage: ".jointsettings limit <amount>",
    run: async (E) => {
      const { c } = await joint.need(E);
      if ((E.args[0] || "").toLowerCase() !== "limit") {
        return `⚙️ *Joint settings*\n\nEach of you can use *${money(c.limit)}* a day without asking.\nAnything more needs both of you.\n\nChange it: *${E.p}jointsettings limit <amount>*\n_Lowering it is instant; raising it needs your partner's approval. 0 means always ask._`;
      }
      const amount = E.args[1] === "0" ? 0 : core.parseAmount(E.args[1], 0);
      if (amount === null) fail(`e.g. *${E.p}jointsettings limit 10k*`);
      if (amount <= c.limit) {
        c.limit = amount;
        return `✅ Daily limit is now *${money(amount)}* each.`;
      }
      return joint.request(E, { type: "limit", amount }, { always: true });
    },
  }),

  define({
    name: "jointassets",
    desc: "Everything you own together",
    usage: ".jointassets",
    run: async (E) => {
      const { c } = await joint.need(E);
      const props = c.props.map((p, i) =>
        `*${i + 1}.* ${social.propLabel(p)} — ${money(world.propertyValue(p, E.now))}\n     ${p.cond}% condition · ${p.insuredUntil > E.now ? `🛡️ ${core.dur(p.insuredUntil - E.now)}` : "not insured"}`);
      const total = c.joint + c.props.reduce((sum, p) => sum + world.propertyValue(p, E.now), 0);
      return (
        `💞 *Joint assets*\n\n💰 Account: ${money(c.joint)}\n${props.length ? `${props.join("\n")}\n` : "🏠 No joint property yet.\n"}\nTotal: *${money(total)}*\n\n` +
        `*${E.p}buyprop <type> joint* · *${E.p}sellprop joint <number>* · *${E.p}insure joint <number>*`
      );
    },
  }),

  define({
    name: "approve",
    desc: "Approve your partner's joint account request",
    usage: ".approve",
    run: async (E) => {
      const { c } = await joint.need(E);
      if (!c.pending) fail("✅ Nothing is waiting for approval.");
      if (c.pending.by === E.me.id) fail(`⏳ That's your own request — your partner has to approve it. *${E.p}deny* cancels it.`);
      const by = await E.tx.get(C.USERS, c.pending.by);
      if (!by) fail("❌ That account no longer exists.");
      const action = c.pending;
      c.pending = null;
      return `👍 *Approved.*\n${await joint.perform(E, c, action, by)}`;
    },
  }),

  define({
    name: "deny",
    aliases: ["reject"],
    desc: "Turn down a joint request, date, proposal or job",
    usage: ".deny",
    run: async (E) => {
      // Someone waiting face to face comes before a request that lasts a day.
      const req = pending.peek("request", E.me.id);
      if (req) {
        const from = await E.tx.get(C.USERS, req.from);
        pending.drop("request", E.me.id);
        const lines = { date: "💔 Not this time", propose: "💔 They said no", marry: "💔 Left at the altar", job: "👔 They passed on the job" };
        return `${lines[req.type] || "🚫 Declined"}${from ? `, ${E.at(from)}` : ""}.`;
      }
      const c = await social.couple(E);
      if (!c?.pending) fail("🤷 There's nothing to turn down.");
      const mine = c.pending.by === E.me.id;
      const text = joint.describe(c.pending);
      c.pending = null;
      return mine ? `🚫 You cancelled your request to ${text}.` : `🚫 ${E.at(await social.partnerOf(E, c))}, your request to ${text} was denied.`;
    },
  }),
];
