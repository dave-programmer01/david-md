const define = require("../../economy/define");
const core = require("../../economy/core");
const world = require("../../economy/world");
const social = require("../../economy/social");
const pending = require("../../economy/pending");
const { MIN, DAY, BUSINESSES, NAMES } = require("../../economy/data");

const { C, fail, money, pick } = core;

const MAX_LEVEL = 10;

function log(biz, amount, note) {
  biz.ledger.unshift({ t: Date.now(), a: Math.round(amount), n: note });
  if (biz.ledger.length > 20) biz.ledger.length = 20;
}

const need = (E) =>
  E.me.business || fail(`❌ You don't own a business. See what you could start: *${E.p}business kinds*`);

const SUBS = {
  async kinds(E) {
    return (
      `🏢 *Businesses you can start*\n\n` +
      Object.entries(BUSINESSES).map(([id, k]) =>
        `${k.emoji} *${k.name}* — ${money(k.cost)}\n     _${id}_ · earns ${money(k.income)}/h · up to ${k.staff} staff`).join("\n") +
      `\n\nStart one with *${E.p}business create <kind> <name>*`
    );
  },

  async create(E, args) {
    const { me } = E;
    if (me.business) fail(`❌ You already run *${me.business.name}*. Close it first to start another.`);
    const [kindId, ...words] = args;
    const kind = core.own(BUSINESSES, (kindId || "").toLowerCase());
    const name = words.join(" ").trim();
    if (!kind || !name) fail(`Pick a kind and a name:\n*${E.p}business create lemonade Sour Power*\n\nKinds: ${Object.keys(BUSINESSES).join(", ")}`);
    if ([...name].length > 30) fail("❌ Keep the name under 30 characters.");
    core.take(me, kind.cost, `Started ${name}`);
    me.business = {
      kind: kindId.toLowerCase(), name, level: 1, treasury: 0, invested: kind.cost, earned: 0,
      staff: [], collectAt: E.now, payrollAt: E.now, at: E.now, ledger: [],
    };
    log(me.business, -kind.cost, "Opened for business");
    await core.news(E.tx, `${kind.emoji} ${me.username} opened *${name}*, a ${kind.name.toLowerCase()}.`);
    core.gainXp(E, me, 50);
    return (
      `${kind.emoji} *${name}* is open!\n\nIt earns *${money(kind.income)}* an hour — collect at least once a day with *${E.p}business collect*.\n` +
      `Hire staff (*${E.p}business hire*) to earn 25% more each, but keep the business account funded for their wages.`
    );
  },

  async info(E) {
    const { me } = E;
    if (!me.business) {
      if (me.employer) {
        const boss = await E.tx.get(C.USERS, me.employer);
        if (boss?.business) return `👔 You work at *${boss.business.name}* for ${boss.username}.\nLeave with *${E.p}business quit*`;
      }
      return SUBS.kinds(E);
    }
    const biz = me.business;
    const s = world.bizState(biz, E.now, await social.perks(E));
    return (
      `${s.kind.emoji} *${biz.name}*\n_${s.kind.name} · level ${biz.level}/${MAX_LEVEL}_\n\n` +
      `💰 Earning     : *${money(s.rate)}*/h\n🧺 To collect  : *${money(s.ready)}* _(fills up after 24h)_\n` +
      `🏦 Account     : ${money(biz.treasury)}\n👥 Staff       : ${biz.staff.length}/${s.kind.staff}\n` +
      `💸 Wages owed  : ${money(s.owed)}\n⬆️ Next level  : ${biz.level < MAX_LEVEL ? money(s.upgradeCost) : "maxed"}\n` +
      `📊 Earned total: ${money(biz.earned)}` +
      (s.strike ? `\n\n✊ *Your staff are on strike!* Income is halved until you run *${E.p}business payroll*.` : "")
    );
  },

  async fund(E, args) {
    const biz = need(E);
    const amount = core.needAmount(args[0], E.me.wallet, `${E.p}business fund 5000`, "put in");
    core.take(E.me, amount, `Funded ${biz.name}`, { spent: false });
    biz.treasury += amount;
    log(biz, amount, "Owner funding");
    return `🏦 *${biz.name}* now has *${money(biz.treasury)}* in its account.`;
  },

  async collect(E) {
    const { me } = E;
    const biz = need(E);
    const s = world.bizState(biz, E.now, await social.perks(E));
    if (s.ready < 1) fail("⏳ Nothing in the till yet. Give it a little time.");
    biz.collectAt = E.now;
    biz.earned += s.ready;
    core.give(me, s.ready, `${biz.name} profits`);
    log(biz, s.ready, "Profits collected");
    core.gainXp(E, me, 12);
    return `💰 Collected *${money(s.ready)}* from *${biz.name}*.` + (s.strike ? `\n✊ _Staff are on strike — run ${E.p}business payroll to get full income back._` : "");
  },

  async upgrade(E) {
    const biz = need(E);
    if (biz.level >= MAX_LEVEL) fail(`🏆 *${biz.name}* is already at the top level.`);
    const cost = world.bizState(biz, E.now).upgradeCost;
    if (biz.treasury < cost) {
      fail(`❌ Upgrading costs *${money(cost)}* from the business account, which has ${money(biz.treasury)}.\nAdd more: *${E.p}business fund ${cost - biz.treasury}*`);
    }
    biz.treasury -= cost;
    biz.invested += cost;
    biz.level += 1;
    log(biz, -cost, `Upgraded to level ${biz.level}`);
    core.gainXp(E, E.me, 60);
    return `⬆️ *${biz.name}* is now level *${biz.level}* — 25% more base income!`;
  },

  async hire(E, args) {
    const { me } = E;
    const biz = need(E);
    const kind = BUSINESSES[biz.kind];
    if (biz.staff.length >= kind.staff) fail(`❌ A ${kind.name.toLowerCase()} fits ${kind.staff} staff at most.`);

    const found = await core.target(E, { args });
    if (!found) {
      const person = { name: pick(NAMES), wage: Math.max(1, Math.round(kind.wage * (0.85 + Math.random() * 0.3))), at: E.now };
      biz.staff.push(person);
      return `👷 Hired *${person.name}* at ${money(person.wage)}/h. Income +25%.\n_Pay wages daily with ${E.p}business payroll. To hire a real player: ${E.p}business hire @user_`;
    }

    const { user } = found;
    if (user.id === me.id) fail("❌ You already work for yourself.");
    if (user.employer) fail(`❌ ${user.username} already works at someone's business.`);
    if (pending.peek("request", user.id)) fail(`⏳ ${user.username} has another request to answer first. Try again in a minute.`);
    const wage = Math.round(kind.wage * 1.5);
    pending.put("request", user.id, { type: "job", from: me.id, wage }, 3 * MIN);
    return (
      `👔 ${E.at(user)}, ${E.at(me)} wants to hire you at *${biz.name}* for *${money(wage)}/h*!\n\n` +
      `*${E.p}accept* to take the job _(3 minutes)_`
    );
  },

  async fire(E, args) {
    const biz = need(E);
    if (!biz.staff.length) fail("❌ You have no staff.");
    const found = await core.target(E, { args, bare: false });
    let i = found ? biz.staff.findIndex((s) => s.userId === found.user.id) : Number((args[0] || "").replace("#", "")) - 1;
    if (!Number.isInteger(i) || !biz.staff[i]) {
      const list = biz.staff.map((s, n) => `*${n + 1}.* ${s.name}${s.userId ? " 👤" : ""} — ${money(s.wage)}/h`).join("\n");
      fail(`Who should go? *${E.p}business fire <number>*\n\n${list}`);
    }
    const s = biz.staff[i];
    let paid = "";
    const worker = s.userId && (await E.tx.get(C.USERS, s.userId));
    if (worker) {
      const wages = Math.min(biz.treasury, world.wageOwed(biz, s, E.now));
      biz.treasury -= wages;
      core.give(worker, wages, `Final wages from ${biz.name}`);
      worker.employer = null;
      paid = wages ? ` ${E.at(worker)} got ${money(wages)} in final wages.` : ` Sorry, ${E.at(worker)}.`;
    }
    biz.staff.splice(i, 1);
    return `👋 *${s.name}* no longer works at *${biz.name}*.${paid}`;
  },

  async payroll(E) {
    const biz = need(E);
    if (!biz.staff.length) fail("✅ No staff, no payroll.");
    const { owed } = world.bizState(biz, E.now);
    if (owed < 1) fail("✅ Everyone is paid up.");
    if (biz.treasury < owed) {
      fail(`❌ Wages come to *${money(owed)}* but the business account has ${money(biz.treasury)}.\n*${E.p}business fund ${owed - biz.treasury}*`);
    }
    const lines = [];
    let total = 0;
    for (const s of biz.staff) {
      const wages = world.wageOwed(biz, s, E.now);
      total += wages;
      const worker = s.userId && (await E.tx.get(C.USERS, s.userId));
      if (worker) core.give(worker, wages, `Wages from ${biz.name}`);
      lines.push(`• ${worker ? E.at(worker) : s.name} — ${money(wages)}`);
    }
    biz.treasury -= total;
    biz.payrollAt = E.now;
    log(biz, -total, "Payroll");
    return `💸 *Payroll done at ${biz.name}*\n\n${lines.join("\n")}\n\nTotal: *${money(total)}* · Account: ${money(biz.treasury)}`;
  },

  async statement(E) {
    const biz = need(E);
    const lines = biz.ledger.slice(0, 15).map((l) => `${l.a >= 0 ? "🟢 +" : "🔴 −"}${money(Math.abs(l.a))} ${l.n} _${core.ago(l.t)}_`);
    return `🧾 *${biz.name}*\n\n${lines.join("\n")}\n\nAccount: *${money(biz.treasury)}* · Earned total: *${money(biz.earned)}*`;
  },

  async close(E, args) {
    const { me } = E;
    const biz = need(E);
    const s = world.bizState(biz, E.now);
    if ((args[0] || "").toLowerCase() !== "confirm") {
      return `⚠️ Close *${biz.name}*? You'd get back about *${money(biz.invested * 0.4 + biz.treasury - s.owed)}* after wages.\nUncollected profits are lost.\n\nSure? *${E.p}business close confirm*`;
    }
    const got = await social.closeBusiness(E, me);
    core.give(me, got, `Closed ${biz.name}`, { earned: false });
    await core.news(E.tx, `🚪 ${me.username} closed *${biz.name}*.`);
    return `🚪 *${biz.name}* is closed. You got *${money(got)}* back.`;
  },

  async quit(E) {
    if (!E.me.employer) fail("❌ You don't work at anyone's business.");
    const boss = await social.quitJob(E, E.me);
    return `👋 You quit${boss?.business ? ` *${boss.business.name}*` : ""}.${boss ? ` Sorry, ${E.at(boss)}.` : ""}`;
  },
};

module.exports = [
  define({
    name: "business",
    aliases: ["biz"],
    desc: "Start and run a business",
    usage: ".business kinds|create|info|fund|collect|upgrade|hire|fire|payroll|statement|close",
    run: async (E) => {
      const sub = (E.args[0] || "info").toLowerCase();
      if (!Object.hasOwn(SUBS, sub)) {
        return `🏢 *${E.p}business* …\n${Object.keys(SUBS).map((s) => `• ${s}`).join("\n")}`;
      }
      return SUBS[sub](E, E.args.slice(1));
    },
  }),
];
