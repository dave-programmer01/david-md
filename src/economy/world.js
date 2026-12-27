const store = require("../store");
const core = require("./core");
const robbery = require("./robbery");
const heist = require("./heist");
const sporty = require("./sporty");
const {
  MIN, HOUR, DAY, ITEMS, SHOP_POOL, BLACK_POOL, PROPERTIES, BUSINESSES, STOCKS, PROJECTS, WEATHERS, BIDDERS,
} = require("./data");

const { C, money, seeded, weighted } = core;

const WEATHER_MS = 6 * HOUR;
const BLACK_MS = 6 * HOUR;
const STOCK_MS = 30 * MIN;
const AUCTION_MS = MIN;
const AUCTION_FEE = 0.05; // only on the old player-to-player auctions

const slot = (now, size) => Math.floor(now / size);
const untilNext = (now, size) => size - (now % size);

// ── Weather ──────────────────────────────────────────────────────────────
// Derived from the clock rather than stored, so it needs no scheduler, agrees
// across restarts, and `.economyweather` can give an honest forecast.
const weatherOfSlot = (s) => weighted(WEATHERS, seeded(`weather:${s}`)());
const weatherAt = (now = Date.now()) => weatherOfSlot(slot(now, WEATHER_MS));
const forecast = (now = Date.now()) => ({ next: weatherOfSlot(slot(now, WEATHER_MS) + 1), in: untilNext(now, WEATHER_MS) });

// ── Rotating shops ───────────────────────────────────────────────────────
function rotation(pool, count, seed, swing, mult) {
  const rnd = seeded(seed);
  const left = [...pool];
  const out = [];
  while (out.length < count && left.length) {
    const id = left.splice(Math.floor(rnd() * left.length), 1)[0];
    out.push({ id, price: Math.round((ITEMS[id].price * (swing[0] + rnd() * (swing[1] - swing[0])) * mult) / 10) * 10 });
  }
  return out;
}

function dailyShop(now = Date.now()) {
  const day = core.dayOf(now);
  const mult = weatherAt(now).prices;
  // The ring is always stocked: a proposal shouldn't depend on the rotation.
  return [
    ...rotation(SHOP_POOL, 7, `shop:${day}`, [0.8, 1.2], mult),
    { id: "ring", price: Math.round(ITEMS.ring.price * mult) },
  ];
}

const blackMarket = (now = Date.now()) =>
  rotation(BLACK_POOL, 3, `black:${slot(now, BLACK_MS)}`, [0.9, 1.4], weatherAt(now).prices);

/** Cars, weapons and heist supplies don't rotate: nobody should wait a week for the one they saved up for. */
const alwaysStocked = (now = Date.now(), kinds = ["vehicle", "weapon", "supply"]) =>
  Object.keys(ITEMS)
    .filter((id) => kinds.includes(ITEMS[id].kind))
    .map((id) => ({ id, price: Math.round((ITEMS[id].price * weatherAt(now).prices) / 10) * 10 }));

// ── Property ─────────────────────────────────────────────────────────────
/** Price multiplier for a property type: a slow wave plus the weather. */
function propertyMarket(type, now = Date.now()) {
  const phase = seeded(`market:${type}`)() * Math.PI * 2;
  const wave = 1 + 0.12 * Math.sin((now / (9 * DAY)) * Math.PI * 2 + phase);
  const w = weatherAt(now).id;
  return wave * (w === "boom" ? 1.05 : w === "recession" ? 0.93 : 1);
}
const listPrice = (type, now) => Math.round((PROPERTIES[type].price * propertyMarket(type, now)) / 100) * 100;
const propertyValue = (prop, now) => Math.round(listPrice(prop.type, now) * (prop.cond / 100));
const rentPerDay = (prop) => Math.round(PROPERTIES[prop.type].rent * (prop.cond / 100));

/** Pay out whole days of rent since each property last paid (a week at most). */
function collectRent(props, now) {
  let total = 0;
  for (const p of props) {
    const days = Math.floor((now - p.rentAt) / DAY);
    if (days < 1) continue;
    total += rentPerDay(p) * Math.min(7, days);
    p.rentAt += days * DAY;
  }
  return total;
}

/**
 * Apply every storm since the owner was last seen. Lazy on purpose: nobody's
 * property needs a timer, and an idle player gets the same result as an active one.
 */
function applyStorms(owner, now) {
  const from = Math.max(slot(owner.stormAt || now, WEATHER_MS), slot(now, WEATHER_MS) - 28);
  const hits = [];
  for (let s = from + 1; s <= slot(now, WEATHER_MS); s++) {
    if (!owner.props.length || weatherOfSlot(s).id !== "storm") continue;
    owner.props.forEach((p, i) => {
      if ((p.insuredUntil || 0) > s * WEATHER_MS) return;
      const rnd = seeded(`storm:${owner.id}:${s}:${i}`);
      if (rnd() > 0.3) return;
      const damage = 10 + Math.floor(rnd() * 16);
      p.cond = Math.max(20, p.cond - damage);
      hits.push(`⛈️ A storm hit your ${PROPERTIES[p.type].emoji} *${PROPERTIES[p.type].name}* — condition now *${p.cond}%*.`);
    });
  }
  owner.stormAt = now;
  return hits;
}

// ── Teams ────────────────────────────────────────────────────────────────
function teamPerks(team, now = Date.now()) {
  const perks = { work: 0, gather: 0, business: 0, interest: 0, daily: 0, members: 0 };
  for (const [id, b] of Object.entries(team?.builds || {})) {
    if (b.doneAt > now || !PROJECTS[id]) continue;
    for (const [k, v] of Object.entries(PROJECTS[id].perk)) perks[k] += v;
  }
  return perks;
}
const teamValue = (team) =>
  team.bank + Object.keys(team.builds || {}).reduce((sum, id) => sum + (PROJECTS[id]?.cost || 0), 0);

// ── Business ─────────────────────────────────────────────────────────────
function bizState(biz, now, perks = null) {
  const kind = BUSINESSES[biz.kind];
  const wagePerHour = biz.staff.reduce((sum, s) => sum + s.wage, 0);
  const unpaidMs = now - biz.payrollAt;
  const strike = biz.staff.length > 0 && unpaidMs > DAY;
  const rate =
    kind.income * (1 + 0.25 * (biz.level - 1)) * (1 + 0.25 * biz.staff.length) *
    weatherAt(now).income * (1 + (perks?.business || 0)) * (strike ? 0.5 : 1);
  return {
    kind, rate, strike, wagePerHour,
    ready: Math.floor(rate * Math.min(24, (now - biz.collectAt) / HOUR)),
    // Hours are per person, so someone hired an hour ago isn't owed for the week.
    owed: Math.floor(biz.staff.reduce((sum, s) => sum + wageOwed(biz, s, now), 0)),
    upgradeCost: Math.round(kind.cost * 0.5 * biz.level),
    value: bizValue(biz),
  };
}
const bizValue = (biz) => Math.round(biz.invested * 0.5) + biz.treasury;
const wageOwed = (biz, s, now) => Math.floor(s.wage * Math.min(72, (now - Math.max(biz.payrollAt, s.at)) / HOUR));

// ── Net worth ────────────────────────────────────────────────────────────
function netWorth(u, state, couple = null, now = Date.now()) {
  const stocks = Object.entries(u.stocks || {}).reduce((sum, [t, h]) => sum + h.shares * (state?.stocks[t]?.price || 0), 0);
  const parts = {
    Wallet: u.wallet,
    Bank: u.bank + Math.floor(u.interest || 0),
    Stocks: Math.floor(stocks),
    Bonds: u.bonds.reduce((sum, b) => sum + b.amount, 0),
    Property: u.props.reduce((sum, p) => sum + propertyValue(p, now), 0),
    Business: core.businessesOf(u).reduce((sum, b) => sum + bizValue(b), 0),
    Items: Object.entries(u.inv).reduce((sum, [id, n]) => sum + (ITEMS[id] ? Math.floor(ITEMS[id].price * 0.4) * n : 0), 0),
    "Joint share": couple
      ? Math.floor((couple.joint + couple.props.reduce((sum, p) => sum + propertyValue(p, now), 0)) / 2)
      : 0,
    Loan: -(u.loan?.owed || 0),
  };
  return { parts, total: Object.values(parts).reduce((a, b) => a + b, 0) };
}

// ── State & stocks ───────────────────────────────────────────────────────
async function state(tx) {
  const s = await tx.get(C.WORLD, "state");
  if (s) return s;
  return tx.set(C.WORLD, "state", {
    treasury: 0, seq: 0, weatherSlot: slot(Date.now(), WEATHER_MS), stockAt: Date.now(),
    stocks: Object.fromEntries(Object.entries(STOCKS).map(([t, d]) => [t, { price: d.base, hist: [d.base] }])),
  });
}

const gaussian = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

/** One market step: noise + weather, pulled gently back toward the base price. */
function stepStocks(s, drift) {
  const moves = [];
  for (const [t, d] of Object.entries(STOCKS)) {
    const st = (s.stocks[t] ||= { price: d.base, hist: [d.base] });
    const r = d.vol * gaussian() + drift + 0.02 * Math.log(d.base / st.price);
    const next = Math.max(0.5, Math.round(st.price * Math.exp(r) * 100) / 100);
    const change = next / st.price - 1;
    if (Math.abs(change) > 0.18) moves.push({ t, change });
    st.price = next;
    st.hist.push(next);
    if (st.hist.length > 48) st.hist.shift();
  }
  return moves;
}

async function nextId(tx) {
  const s = await state(tx);
  s.seq += 1;
  return String(s.seq);
}

// ── Auctions ─────────────────────────────────────────────────────────────
/** One of the regulars buys it, for a lot or for a little — or nobody does. */
async function sellToBidder(tx, a, seller, label) {
  const who = `@${core.numberOf(seller.jid)}`;
  const say = (text) => tx.after(() => core.notify(a.chat, text, [seller.jid]));
  const bidder = weighted(BIDDERS);
  if (bidder.kind === "none") {
    core.addItem(seller, a.item, a.qty);
    return say(`🔨 *No takers.* 🦗\n\nNobody in the room wanted ${who}'s ${label}, so it's back in their bag. Try again any time.`);
  }

  const { name, emoji, how } = core.pick(bidder.who);
  const value = ITEMS[a.item].price * a.qty;
  const [min, max] = bidder.pays;
  const paid = core.give(seller, Math.max(1, value * (min + Math.random() * (max - min))), `Auctioned ${ITEMS[a.item].name}`, { earned: false });
  const share = Math.round((paid / value) * 100);
  if (bidder.kind === "poor") {
    return say(`🔨 *Sold…* 🥲\n\n${emoji} *${name}* ${how} and got ${who}'s ${label} for *${money(paid)}*.\n_That's ${share}% of what it's worth. Better luck next time!_`);
  }
  await core.news(tx, `🤑 ${name} paid ${money(paid)} for ${seller.username}'s ${ITEMS[a.item].name}.`);
  return say(`🔨 *SOLD TO A RICH BIDDER!* 🤑\n\n${emoji} *${name}* ${how} and paid ${who} *${money(paid)}* for the ${label}!\n_That's ${share}% of what it's worth._`);
}

async function settleAuctions(tx, now) {
  const auctions = await tx.get(C.WORLD, "auctions");
  if (!auctions) return;
  for (const a of Object.values(auctions)) {
    if (a.ends > now) continue;
    delete auctions[a.id];
    const seller = await tx.get(C.USERS, a.seller);
    const winner = a.top ? await tx.get(C.USERS, a.top.by) : null;
    const label = core.itemLabel(a.item, a.qty);

    if (a.npc) {
      if (seller) await sellToBidder(tx, a, seller, label);
      continue;
    }

    // Auctions from when players bid against each other finish on those terms.
    if (winner) {
      core.addItem(winner, a.item, a.qty);
      const fee = Math.ceil(a.top.amount * AUCTION_FEE);
      if (seller) core.give(seller, a.top.amount - fee, `Auction sale: ${ITEMS[a.item].name}`);
      await core.toTreasury(tx, fee);
      await core.news(tx, `🔨 ${label} sold at auction for ${money(a.top.amount)}.`);
      const who = [winner.jid, seller?.jid].filter(Boolean);
      tx.after(() => core.notify(a.chat,
        `🔨 *Sold!* ${label} goes to @${core.numberOf(winner.jid)} for *${money(a.top.amount)}*` +
        (seller ? `\n@${core.numberOf(seller.jid)} receives ${money(a.top.amount - fee)} after the 5% fee.` : ""), who));
    } else if (seller) {
      core.addItem(seller, a.item, a.qty);
      tx.after(() => core.notify(a.chat, `🔨 No bids on ${label} — it's back with @${core.numberOf(seller.jid)}.`, [seller.jid]));
    }
  }
}

// ── Court ────────────────────────────────────────────────────────────────
/** Rule on a trial and settle it. Removes the trial; returns the announcement. */
async function closeTrial(tx, trial) {
  const trials = (await tx.get(C.WORLD, "trials")) || {};
  delete trials[trial.id];

  const plaintiff = await tx.get(C.USERS, trial.plaintiff);
  const defendant = await tx.get(C.USERS, trial.defendant);
  if (!plaintiff || !defendant) return { text: "⚖️ Case dismissed — one of the parties has left the economy.", mentions: [] };

  const votes = Object.values(trial.votes);
  const guiltyVotes = votes.filter((v) => v === "guilty").length;
  const innocentVotes = votes.length - guiltyVotes;
  const lawyer = core.takeItem(defendant, "lawyer");

  let guilty;
  let how;
  if (guiltyVotes !== innocentVotes) {
    guilty = guiltyVotes > innocentVotes;
    how = `The jury voted *${guiltyVotes}–${innocentVotes}*.`;
    if (guilty && lawyer && core.chance(0.35)) {
      guilty = false;
      how += " But the defence found a technicality!";
    }
  } else {
    const p = Math.min(0.9, Math.max(0.1, 0.5 + defendant.crime.heat * 0.08 - (lawyer ? 0.3 : 0)));
    guilty = core.chance(p);
    how = votes.length ? "The jury was split, so the judge decided." : "No jury turned up, so the judge decided.";
  }

  const mentions = [plaintiff.jid, defendant.jid];
  const p = `@${core.numberOf(plaintiff.jid)}`;
  const d = `@${core.numberOf(defendant.jid)}`;
  const history = (u, text) => {
    u.crime.history.unshift({ t: Date.now(), text });
    if (u.crime.history.length > 20) u.crime.history.length = 20;
  };

  if (guilty) {
    const due = Math.round(trial.amount * 1.5);
    const paid = core.seize(defendant, due, `Court: paid ${plaintiff.username}`);
    core.give(plaintiff, paid, `Court: won against ${defendant.username}`, { earned: false });
    defendant.crime.heat = Math.min(5, defendant.crime.heat + 1);
    defendant.crime.heatAt = Date.now();
    defendant.crime.lostCases += 1;
    plaintiff.crime.won += 1;
    history(defendant, `Found guilty of ${trial.kind} against ${plaintiff.username}, paid ${money(paid)}`);
    history(plaintiff, `Won in court against ${defendant.username}, got ${money(paid)}`);
    await core.news(tx, `⚖️ ${defendant.username} was found guilty of ${trial.kind}.`);
    return {
      text: `⚖️ *GUILTY!* ${how}\n\n${d} pays ${p} *${money(paid)}*` +
        (paid < due ? ` _(all they had of the ${money(due)} owed)_` : "") + ` and gains a wanted star.`,
      mentions,
    };
  }

  const paid = core.seize(plaintiff, 500, `Court: legal costs to ${defendant.username}`);
  core.give(defendant, paid, `Court: legal costs from ${plaintiff.username}`, { earned: false });
  defendant.crime.won += 1;
  plaintiff.crime.lostCases += 1;
  history(defendant, `Cleared of ${trial.kind} against ${plaintiff.username}`);
  history(plaintiff, `Lost in court against ${defendant.username}`);
  return { text: `⚖️ *NOT GUILTY!* ${how}\n\n${d} walks free, and ${p} covers *${money(paid)}* in legal costs.`, mentions };
}

async function closeTrials(tx, now) {
  const trials = await tx.get(C.WORLD, "trials");
  for (const trial of Object.values(trials || {})) {
    if (trial.closes > now) continue;
    const { text, mentions } = await closeTrial(tx, trial);
    tx.after(() => core.notify(trial.chat, text, mentions));
  }
}

// ── The tick ─────────────────────────────────────────────────────────────
/** Bring the world up to date. Runs before every command and once a minute. */
async function tick(tx, now = Date.now()) {
  const s = await state(tx);

  const ws = slot(now, WEATHER_MS);
  if (s.weatherSlot !== ws) {
    const before = weatherOfSlot(s.weatherSlot);
    const after = weatherOfSlot(ws);
    s.weatherSlot = ws;
    if (before.id !== after.id) await core.news(tx, `${after.emoji} Economy weather: *${after.name}*. ${after.desc}`);
  }

  // Catch up after downtime, but only by a day: more steps would just be noise.
  const due = Math.floor((now - s.stockAt) / STOCK_MS);
  if (due > 0) {
    const steps = Math.min(48, due);
    let moves = [];
    for (let i = 0; i < steps; i++) moves = stepStocks(s, weatherAt(now - (steps - 1 - i) * STOCK_MS).drift);
    s.stockAt += due * STOCK_MS;
    for (const m of moves) {
      await core.news(tx, `${m.change > 0 ? "🚀" : "📉"} ${m.t} ${m.change > 0 ? "jumps" : "crashes"} ${core.pct(m.change)} in half an hour.`);
    }
  }

  await settleAuctions(tx, now);
  await closeTrials(tx, now);
  await robbery.settle(tx, now);
  await heist.settle(tx, now);
  await sporty.settle(tx, now);
}

async function runTick() {
  const tx = new core.Tx();
  await tick(tx, Date.now());
  await tx.commit();
  return tx;
}

/** Everything that has to be caught up on an account before a command sees it. */
async function maintain(E, u) {
  const { now } = E;
  const c = u.crime;
  if (c.heat > 0) {
    const steps = Math.floor((now - c.heatAt) / (6 * HOUR));
    if (steps > 0) {
      c.heat = Math.max(0, c.heat - steps);
      c.heatAt += steps * 6 * HOUR;
    }
  }
  for (const [id, claim] of Object.entries(c.claims)) if (now - claim.at > DAY) delete c.claims[id];

  core.rollWeek(u, now);
  await accrueInterest(E.tx, u, now);
  E.notes.push(...applyStorms(u, now));

  if (u.loan && now > u.loan.due) {
    const paid = core.seize(u, u.loan.owed, "Loan auto-repayment");
    u.loan.owed -= paid;
    u.loansLate += 1;
    u.credit = Math.max(300, u.credit - 40);
    if (u.loan.owed <= 0) {
      u.loan = null;
      E.notes.push(`🏦 Your loan was overdue, so the bank took *${money(paid)}*. It's settled, but your credit score dropped.`);
    } else {
      u.loan.owed = Math.ceil(u.loan.owed * 1.1);
      u.loan.due = now + 2 * DAY;
      E.notes.push(`🏦 Your loan is overdue! The bank took *${money(paid)}*; you still owe *${money(u.loan.owed)}* (10% late fee, 2 more days).`);
    }
  }
}

const BANK_RATE = 0.005; // per day
async function bankRate(tx, u, now) {
  const team = await tx.get(C.TEAMS, u.teamId);
  return BANK_RATE * weatherAt(now).interest * (1 + teamPerks(team, now).interest);
}
async function accrueInterest(tx, u, now) {
  if (u.bank > 0) u.interest += (u.bank * (await bankRate(tx, u, now)) * (now - u.interestAt)) / DAY;
  u.interestAt = now;
}

async function tickNow() {
  if (!store.isConnected) return;
  try {
    const tx = await core.exclusive(runTick);
    await core.runAfters(tx);
  } catch (err) {
    console.error("Economy tick failed:", err.message);
  }
}

// Auctions, trials, robberies, heists and matches have deadlines, and people
// expect them to end on time even if nobody happens to type a command.
let timer = null;
function start() {
  if (timer) return;
  timer = setInterval(tickNow, MIN);
  if (timer.unref) timer.unref();
}

/**
 * Tick at a particular moment, for deadlines a whole group is waiting on. Only
 * for punctuality: if the bot restarts first, the minute timer picks it up.
 */
function wakeIn(ms) {
  const t = setTimeout(tickNow, ms);
  if (t.unref) t.unref();
}

module.exports = {
  WEATHER_MS, BLACK_MS, STOCK_MS, AUCTION_MS, AUCTION_FEE, slot, untilNext,
  weatherAt, forecast, dailyShop, blackMarket, alwaysStocked,
  listPrice, propertyValue, rentPerDay, collectRent, applyStorms,
  teamPerks, teamValue, bizState, wageOwed, netWorth,
  state, nextId, closeTrial, tick, runTick, maintain, bankRate, start, wakeIn,
};
