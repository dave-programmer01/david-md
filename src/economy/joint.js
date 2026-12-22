const core = require("./core");
const world = require("./world");
const social = require("./social");
const { PROPERTIES } = require("./data");

const { C, fail, money } = core;

const newProp = (type, paid, now) => ({ type, paid, at: now, cond: 100, rentAt: now, insuredUntil: 0 });

async function need(E) {
  const found = await social.needCouple(E);
  if (!social.jointOpen(found.c)) fail(`🔐 Joint accounts open once you're *engaged*. Next step: *${E.p}${found.c.stage === "dating" ? "engage" : "propose"}*`);
  return found;
}

/** What each partner has already used today without asking. */
function usedToday(c, userId, now) {
  const day = core.dayOf(now);
  if (c.used?.day !== day) c.used = { day, by: {} };
  return c.used.by[userId] || 0;
}

function describe(a) {
  switch (a.type) {
    case "withdraw": return `withdraw *${money(a.amount)}*`;
    case "pay": return `pay *${a.toName}* ${money(a.amount)}`;
    case "buyprop": return `buy a *${PROPERTIES[a.prop].name}* for ${money(a.amount)}`;
    case "sellprop": return `sell your joint *${PROPERTIES[a.prop].name}* for about ${money(a.amount)}`;
    case "limit": return `raise the daily limit to *${money(a.amount)}*`;
    default: return a.type;
  }
}

/** Carry out a joint action. `by` is whoever asked for it. */
async function perform(E, c, a, by) {
  const spend = (note) => {
    if (c.joint < a.amount) fail(`❌ The joint account only has *${money(c.joint)}*.`);
    c.joint -= a.amount;
    social.jointLog(c, -a.amount, note);
  };

  switch (a.type) {
    case "withdraw":
      spend(`${by.username} withdrew`);
      core.give(by, a.amount, "From the joint account", { earned: false });
      return `✅ ${E.at(by)} withdrew *${money(a.amount)}*. Joint balance: *${money(c.joint)}*`;

    case "pay": {
      const to = await E.tx.get(C.USERS, a.to);
      if (!to) fail("❌ That player no longer exists.");
      const fee = Math.max(1, Math.ceil(a.amount * 0.02));
      spend(`Paid ${to.username}`);
      core.give(to, a.amount - fee, `From ${by.username}'s joint account`, { earned: false });
      await core.toTreasury(E.tx, fee);
      return `💸 Paid ${E.at(to)} *${money(a.amount - fee)}* from the joint account.\n_Fee: ${money(fee)} (2%)_`;
    }

    case "buyprop":
      spend(`Bought ${PROPERTIES[a.prop].name}`);
      c.props.push(newProp(a.prop, a.amount, E.now));
      return `🔑 The ${PROPERTIES[a.prop].emoji} *${PROPERTIES[a.prop].name}* is now yours, together! Its rent goes to the joint account.`;

    case "sellprop": {
      const i = c.props.findIndex((p) => p.type === a.prop && p.at === a.boughtAt);
      if (i < 0) fail("❌ That property has already gone.");
      const value = Math.floor(world.propertyValue(c.props[i], E.now) * 0.95);
      c.props.splice(i, 1);
      c.joint += value;
      social.jointLog(c, value, `Sold ${PROPERTIES[a.prop].name}`);
      return `💰 Sold the ${PROPERTIES[a.prop].emoji} ${PROPERTIES[a.prop].name}. *${money(value)}* went to the joint account.`;
    }

    case "limit":
      c.limit = a.amount;
      return `✅ Either of you can now use up to *${money(a.amount)}* a day without asking.`;

    default:
      return fail("❌ I don't recognise that request any more.");
  }
}

/** Do it now if it's within the daily limit, otherwise ask the partner. */
async function request(E, action, { always = false } = {}) {
  const { c, partner } = await need(E);
  const used = usedToday(c, E.me.id, E.now);
  if (!always && used + action.amount <= c.limit) {
    const text = await perform(E, c, action, E.me);
    c.used.by[E.me.id] = used + action.amount;
    return text;
  }
  if (c.pending) fail(`⏳ There's already a request waiting: ${describe(c.pending)}.\n*${E.p}approve* or *${E.p}deny* it first.`);
  if (["withdraw", "pay", "buyprop"].includes(action.type) && c.joint < action.amount) fail(`❌ That needs *${money(action.amount)}*, and the joint account has ${money(c.joint)}.`);
  c.pending = { ...action, by: E.me.id, at: E.now };
  return (
    `🔐 ${E.at(partner)}, ${E.at(E.me)} wants to ${describe(action)}.\n\n*${E.p}approve* or *${E.p}deny* _(24 hours)_` +
    (always ? "" : `\n_Over the ${money(c.limit)} daily limit, so it needs you both._`)
  );
}

module.exports = { newProp, need, usedToday, describe, perform, request };
