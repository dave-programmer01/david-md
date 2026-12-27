const define = require("../../economy/define");
const core = require("../../economy/core");
const world = require("../../economy/world");
const social = require("../../economy/social");
const pending = require("../../economy/pending");
const { MIN, DAY, BUSINESSES, NAMES } = require("../../economy/data");

const { C, fail, money, pick } = core;

const MAX_LEVEL = 10;
const MAX_OWNED = 5;

function log(biz, amount, note) {
  biz.ledger.unshift({ t: Date.now(), a: Math.round(amount), n: note });
  if (biz.ledger.length > 20) biz.ledger.length = 20;
}

/**
 * Which business a command is about, and the words left once its id is taken
 * out: "2 5000" is business 2 and ["5000"]. The id can be left out by anyone
 * who owns just one.
 */
function choose(E, args, usage) {
  const at = args.findIndex((a) => !a.startsWith("@"));
  const id = core.parseId(args[at]);
  return { biz: social.ownBusiness(E, id, `business ${usage}`), args: id === null ? args : args.filter((_, i) => i !== at) };
}

/** The one named by its id, or every business they own. */
function chooseAll(E, args, usage) {
  const all = core.businessesOf(E.me);
  const every = !args.length || args[0].toLowerCase() === "all";
  return all.length && every ? all : [choose(E, args, usage).biz];
}

async function payStaff(E, biz) {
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
}

const SUBS = {
  async kinds(E) {
    return (
      `🏢 *Businesses you can start*\n\n` +
      Object.entries(BUSINESSES).map(([id, k]) =>
        `${k.emoji} *${k.name}* — ${money(k.cost)}\n     _${id}_ · earns ${money(k.income)}/h · up to ${k.staff} staff`).join("\n") +
      `\n\nStart one with *${E.p}business create <kind> <name>*\n_You can own up to ${MAX_OWNED} at once._`
    );
  },

  async create(E, args) {
    const { me } = E;
    if (me.businesses.length >= MAX_OWNED) {
      fail(`❌ You already own ${MAX_OWNED} businesses, and that's the most. Close one to start another:\n\n${me.businesses.map(social.bizLabel).join("\n")}\n\n*${E.p}business close <id>*`);
    }
    const [kindId, ...words] = args;
    const kind = core.own(BUSINESSES, (kindId || "").toLowerCase());
    const name = words.join(" ").trim();
    if (!kind || !name) fail(`Pick a kind and a name:\n*${E.p}business create lemonade Sour Power*\n\nKinds: ${Object.keys(BUSINESSES).join(", ")}`);
    if ([...name].length > 30) fail("❌ Keep the name under 30 characters.");
    core.take(me, kind.cost, `Started ${name}`);
    me.bizSeq += 1; // never reused, so an old id can't end up meaning a new business
    const biz = {
      id: me.bizSeq, kind: kindId.toLowerCase(), name, level: 1, treasury: 0, invested: kind.cost, earned: 0,
      staff: [], collectAt: E.now, payrollAt: E.now, at: E.now, ledger: [],
    };
    me.businesses.push(biz);
    log(biz, -kind.cost, "Opened for business");
    await core.news(E.tx, `${kind.emoji} ${me.username} opened *${name}*, a ${kind.name.toLowerCase()}.`);
    return (
      `${kind.emoji} *${name}* is open! Its id is *#${biz.id}*.\n\nIt earns *${money(kind.income)}* an hour — collect at least once a day with *${E.p}business collect*.\n` +
      `Hire staff (*${E.p}business hire ${biz.id}*) to earn 25% more each, but keep the business account funded for their wages.` +
      (me.businesses.length > 1 ? `\n\nYou now own *${me.businesses.length}* businesses. See them all: *${E.p}business*` : "")
    );
  },

  async list(E) {
    const { me } = E;
    if (!me.businesses.length) return SUBS.info(E, []);
    const perks = await social.perks(E);
    const rows = me.businesses.map((biz) => ({ biz, s: world.bizState(biz, E.now, perks) }));
    const sum = (key) => money(rows.reduce((total, r) => total + r.s[key], 0));
    return (
      `🏢 *Your businesses* (${rows.length}/${MAX_OWNED})\n\n` +
      rows.map(({ biz, s }) =>
        `${social.bizLabel(biz)} — level ${biz.level}\n     ${money(s.rate)}/h · ${money(s.ready)} to collect · ${biz.staff.length}/${s.kind.staff} staff` +
        (s.strike ? `\n     ✊ On strike — *${E.p}business payroll ${biz.id}*` : "")).join("\n") +
      `\n\nTogether: *${sum("rate")}*/h · *${sum("ready")}* to collect\n\n` +
      `Collect from all: *${E.p}business collect*\nLook at one: *${E.p}business ${rows[0].biz.id}*\n` +
      `_Use the id for the rest too, like ${E.p}business upgrade ${rows[0].biz.id}_`
    );
  },

  async info(E, args) {
    const { me } = E;
    if (!me.businesses.length) {
      const job = await social.workplace(E, me);
      if (job) return `👔 You work at *${job.biz.name}* for ${job.boss.username}.\nLeave with *${E.p}business quit*`;
      return SUBS.kinds(E);
    }
    if (!args.length && me.businesses.length > 1) return SUBS.list(E);
    const { biz } = choose(E, args, "info <id>");
    const s = world.bizState(biz, E.now, await social.perks(E));
    return (
      `${s.kind.emoji} *${biz.name}*  #${biz.id}\n_${s.kind.name} · level ${biz.level}/${MAX_LEVEL}_\n\n` +
      `💰 Earning     : *${money(s.rate)}*/h\n🧺 To collect  : *${money(s.ready)}* _(fills up after 24h)_\n` +
      `🏦 Account     : ${money(biz.treasury)}\n👥 Staff       : ${biz.staff.length}/${s.kind.staff}\n` +
      `💸 Wages owed  : ${money(s.owed)}\n⬆️ Next level  : ${biz.level < MAX_LEVEL ? money(s.upgradeCost) : "maxed"}\n` +
      `📊 Earned total: ${money(biz.earned)}` +
      (s.strike ? `\n\n✊ *Your staff are on strike!* Income is halved until you run *${E.p}business payroll ${biz.id}*.` : "")
    );
  },

  async fund(E, args) {
    // A number on its own is the amount, not an id.
    const usage = "fund <id> 5000";
    const { biz, args: [coins] } = args.length > 1 || args[0]?.startsWith("#")
      ? choose(E, args, usage)
      : { biz: social.ownBusiness(E, null, `business ${usage}`), args };
    const amount = core.needAmount(coins, E.me.wallet, `${E.p}business fund ${biz.id} 5000`, "put in");
    core.take(E.me, amount, `Funded ${biz.name}`, { spent: false });
    biz.treasury += amount;
    log(biz, amount, "Owner funding");
    return `🏦 *${biz.name}* now has *${money(biz.treasury)}* in its account.`;
  },

  async collect(E, args) {
    const perks = await social.perks(E);
    const tills = chooseAll(E, args, "collect <id>")
      .map((biz) => ({ biz, s: world.bizState(biz, E.now, perks) }))
      .filter((t) => t.s.ready >= 1);
    if (!tills.length) fail("⏳ Nothing in the till yet. Give it a little time.");
    let total = 0;
    for (const { biz, s } of tills) {
      total += s.ready;
      biz.collectAt = E.now;
      biz.earned += s.ready;
      core.give(E.me, s.ready, `${biz.name} profits`);
      log(biz, s.ready, "Profits collected");
    }
    const strikes = tills.filter((t) => t.s.strike)
      .map(({ biz }) => `\n✊ _Staff at ${biz.name} are on strike — run ${E.p}business payroll ${biz.id} to get full income back._`).join("");
    if (tills.length === 1) return `💰 Collected *${money(total)}* from *${tills[0].biz.name}*.${strikes}`;
    return (
      `💰 Collected *${money(total)}* from ${tills.length} businesses.\n\n` +
      tills.map(({ biz, s }) => `${social.bizLabel(biz)} — ${money(s.ready)}`).join("\n") + (strikes && `\n${strikes}`)
    );
  },

  async upgrade(E, args) {
    const { biz } = choose(E, args, "upgrade <id>");
    if (biz.level >= MAX_LEVEL) fail(`🏆 *${biz.name}* is already at the top level.`);
    const cost = world.bizState(biz, E.now).upgradeCost;
    if (biz.treasury < cost) {
      fail(`❌ Upgrading costs *${money(cost)}* from the business account, which has ${money(biz.treasury)}.\nAdd more: *${E.p}business fund ${biz.id} ${cost - biz.treasury}*`);
    }
    biz.treasury -= cost;
    biz.invested += cost;
    biz.level += 1;
    log(biz, -cost, `Upgraded to level ${biz.level}`);
    return `⬆️ *${biz.name}* is now level *${biz.level}* — 25% more base income!`;
  },

  async hire(E, words) {
    const { me } = E;
    const { biz, args } = choose(E, words, "hire <id> [@user]");
    const kind = BUSINESSES[biz.kind];
    if (biz.staff.length >= kind.staff) fail(`❌ A ${kind.name.toLowerCase()} fits ${kind.staff} staff at most.`);

    const found = await core.target(E, { args });
    if (!found) {
      const person = { name: pick(NAMES), wage: Math.max(1, Math.round(kind.wage * (0.85 + Math.random() * 0.3))), at: E.now };
      biz.staff.push(person);
      return `👷 Hired *${person.name}* at ${money(person.wage)}/h. Income +25%.\n_Pay wages daily with ${E.p}business payroll. To hire a real player: ${E.p}business hire ${biz.id} @user_`;
    }

    const { user } = found;
    if (user.id === me.id) fail("❌ You already work for yourself.");
    if (user.employer) fail(`❌ ${user.username} already works at someone's business.`);
    if (pending.peek("request", user.id)) fail(`⏳ ${user.username} has another request to answer first. Try again in a minute.`);
    const wage = Math.round(kind.wage * 1.5);
    pending.put("request", user.id, { type: "job", from: me.id, biz: biz.id, wage }, 3 * MIN);
    return (
      `👔 ${E.at(user)}, ${E.at(me)} wants to hire you at *${biz.name}* for *${money(wage)}/h*!\n\n` +
      `*${E.p}accept* to take the job _(3 minutes)_`
    );
  },

  async fire(E, words) {
    const { me } = E;
    const usage = "fire <id> <number>";
    if (!me.businesses.length) social.ownBusiness(E, null, `business ${usage}`);
    const found = await core.target(E, { args: words, bare: false });
    const numbers = words.filter((a) => !a.startsWith("@"));
    const spot = (b) => b.staff.findIndex((s) => s.userId === found.user.id);
    let biz = found && me.businesses.find((b) => spot(b) >= 0);
    let i;
    if (biz) i = spot(biz); // naming a worker is enough: they only have one job
    else {
      if (found && (!numbers.length || numbers.length < words.length)) fail(`❌ ${found.user.username} doesn't work for you.`);
      // On its own, a number is the staff member if you own one business. If you
      // own several it's the business, and you get the list of who works there.
      const picked = me.businesses.length === 1 && numbers.length === 1 ? { biz: me.businesses[0], args: numbers } : choose(E, numbers, usage);
      biz = picked.biz;
      i = (core.parseId(picked.args[0]) || 0) - 1;
    }
    if (!biz.staff.length) fail(`❌ *${biz.name}* has no staff.`);
    if (!biz.staff[i]) {
      const list = biz.staff.map((s, n) => `*${n + 1}.* ${s.name}${s.userId ? " 👤" : ""} — ${money(s.wage)}/h`).join("\n");
      fail(`Who should go? *${E.p}business fire ${biz.id} <number>*\n\n${list}`);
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

  async payroll(E, args) {
    const staffed = chooseAll(E, args, "payroll <id>").filter((b) => b.staff.length);
    if (!staffed.length) fail("✅ No staff, no payroll.");
    const due = staffed.map((biz) => ({ biz, owed: world.bizState(biz, E.now).owed })).filter((d) => d.owed >= 1);
    if (!due.length) fail("✅ Everyone is paid up.");
    // One business short of cash doesn't stop the others paying their staff.
    const parts = [];
    const short = [];
    for (const { biz, owed } of due) {
      if (biz.treasury >= owed) parts.push(await payStaff(E, biz));
      else short.push(`❌ Wages at *${biz.name}* come to *${money(owed)}* but its account has ${money(biz.treasury)}.\n*${E.p}business fund ${biz.id} ${owed - biz.treasury}*`);
    }
    if (!parts.length) fail(short.join("\n\n"));
    return [...parts, ...short].join("\n\n");
  },

  async statement(E, args) {
    const { biz } = choose(E, args, "statement <id>");
    const lines = biz.ledger.slice(0, 15).map((l) => `${l.a >= 0 ? "🟢 +" : "🔴 −"}${money(Math.abs(l.a))} ${l.n} _${core.ago(l.t)}_`);
    return `🧾 *${biz.name}*\n\n${lines.join("\n")}\n\nAccount: *${money(biz.treasury)}* · Earned total: *${money(biz.earned)}*`;
  },

  async close(E, words) {
    const { me } = E;
    const { biz, args } = choose(E, words, "close <id>");
    const s = world.bizState(biz, E.now);
    if ((args[0] || "").toLowerCase() !== "confirm") {
      return `⚠️ Close *${biz.name}*? You'd get back about *${money(biz.invested * 0.4 + biz.treasury - s.owed)}* after wages.\nUncollected profits are lost.\n\nSure? *${E.p}business close ${biz.id} confirm*`;
    }
    const got = await social.closeBusiness(E, me, biz);
    core.give(me, got, `Closed ${biz.name}`, { earned: false });
    await core.news(E.tx, `🚪 ${me.username} closed *${biz.name}*.`);
    return `🚪 *${biz.name}* is closed. You got *${money(got)}* back.`;
  },

  async quit(E) {
    if (!E.me.employer) fail("❌ You don't work at anyone's business.");
    const job = await social.quitJob(E, E.me);
    return `👋 You quit${job ? ` *${job.biz.name}*` : ""}.${job ? ` Sorry, ${E.at(job.boss)}.` : ""}`;
  },
};

module.exports = [
  define({
    name: "business",
    aliases: ["biz"],
    desc: "Start and run up to 5 businesses",
    usage: ".business kinds|create|list|info|fund|collect|upgrade|hire|fire|payroll|statement|close",
    run: async (E) => {
      if (core.parseId(E.args[0]) !== null) return SUBS.info(E, E.args); // .business 2
      const sub = (E.args[0] || "info").toLowerCase();
      if (!Object.hasOwn(SUBS, sub)) {
        return `🏢 *${E.p}business* …\n${Object.keys(SUBS).map((s) => `• ${s}`).join("\n")}\n\n_If you own several, add the id: ${E.p}business upgrade 2_`;
      }
      return SUBS[sub](E, E.args.slice(1));
    },
  }),
];
