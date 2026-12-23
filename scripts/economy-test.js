#!/usr/bin/env node
/**
 * Behaviour tests for the economy — run with `npm run test:economy`.
 *
 * Every step goes through the real message handler with a fake socket, against a
 * throwaway data folder, with a clock the test can move. After the scripted
 * scenarios, a fuzz run throws random commands at it and checks
 * that the books still add up.
 *
 * To run it on Redis instead of files, point TEST_REDIS_URL at an EMPTY server.
 */
process.env.SESSION_ID = process.env.SESSION_ID || "test-only";
delete process.env.DATABASE_URL;
delete process.env.REDIS_URL; // never the real one

const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");

const S = require("../src/settings");
S.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "eco-test-"));
S.DATABASE_URL = "";
S.REDIS_URL = process.env.TEST_REDIS_URL || "";

const db = require("../src/db");
const store = require("../src/store");
const registry = require("../src/lib/registry");
const { metaCache } = require("../src/lib/ctx");
const { handleMessageUpsert } = require("../src/handlers/message");
const world = require("../src/economy/world");
const core = require("../src/economy/core");
const { ITEMS, HOUR, DAY, MIN } = require("../src/economy/data");

const { C } = core;

// ── Clock and dice ───────────────────────────────────────────────────────
const realNow = Date.now;
let offset = 0;
Date.now = () => realNow() + offset;
const skip = (ms) => { offset += ms; };
const realRandom = Math.random;
const withDice = async (value, fn) => {
  Math.random = () => value;
  try { return await fn(); } finally { Math.random = realRandom; }
};

// ── Fake WhatsApp ────────────────────────────────────────────────────────
const log = console.log;
const GROUP = "111@g.us";
const LID_GROUP = "222@g.us";
const person = (n) => ({ pn: `2348000000${n}@s.whatsapp.net`, lid: `99900${n}@lid`, name: `P${n}` });
const [ann, bob, cat, dan, eve] = [101, 102, 103, 104, 105].map(person);
const people = [ann, bob, cat, dan, eve];

let outbox = [];
const sock = {
  user: { id: "15550000000:1@s.whatsapp.net", lid: "5550@lid" },
  sendMessage: async (jid, content) => {
    outbox.push({ jid, text: content.text || "", mentions: content.mentions || [] });
    return { key: { id: `BOT${outbox.length}` } };
  },
  groupMetadata: async (jid) => ({
    subject: "Test", addressingMode: jid === LID_GROUP ? "lid" : "pn",
    participants: people.map((p) => (jid === LID_GROUP ? { id: p.lid, phoneNumber: p.pn } : { id: p.pn, lid: p.lid })),
  }),
};
let seq = 0;

/** Send a message as someone and return the bot's replies. {bob} becomes a mention. */
async function say(who, text, { chat = GROUP } = {}) {
  const lid = chat === LID_GROUP;
  const mentioned = [];
  const body = text.replace(/\{(\w+)\}/g, (_, n) => {
    const p = { ann, bob, cat, dan, eve }[n];
    const jid = lid ? p.lid : p.pn;
    mentioned.push(jid);
    return `@${jid.split("@")[0]}`;
  });
  const before = outbox.length;
  await handleMessageUpsert(sock, {
    type: "notify",
    messages: [{
      key: { remoteJid: chat, id: `MSG${++seq}`, fromMe: false, participant: lid ? who.lid : who.pn, ...(lid ? { participantAlt: who.pn } : {}) },
      pushName: who.name,
      messageTimestamp: Math.floor(Date.now() / 1000),
      message: { extendedTextMessage: { text: body, contextInfo: { mentionedJid: mentioned } } },
    }],
  });
  return outbox.slice(before).map((m) => m.text).join("\n---\n");
}

const acc = async (p) => db.raw().get(C.USERS, await db.raw().get(C.IDS, p.pn));
/** Change an account directly, for setting the scene. */
async function patch(p, fn) {
  const u = structuredClone(await acc(p));
  fn(u);
  await db.raw().set(C.USERS, u.id, u);
}
const couple = async (p) => db.raw().get(C.COUPLES, (await acc(p)).coupleId);

// ── Invariants ───────────────────────────────────────────────────────────
async function checkBooks() {
  const problems = [];
  const walk = (v, where) => {
    if (typeof v === "number" && !Number.isFinite(v)) problems.push(`${where} is ${v}`);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${where}.${k}`);
  };
  const users = await db.raw().all(C.USERS);
  const couples = await db.raw().all(C.COUPLES);
  const teams = await db.raw().all(C.TEAMS);
  const names = await db.raw().all(C.NAMES);
  for (const col of Object.values(C)) walk(await db.raw().all(col), col);

  for (const u of Object.values(users)) {
    const who = u.username;
    for (const key of ["wallet", "bank", "interest", "uses"]) if (u[key] < 0) problems.push(`${who}.${key} is ${u[key]}`);
    for (const key of ["wallet", "bank", "uses"]) if (!Number.isInteger(u[key])) problems.push(`${who}.${key} not whole: ${u[key]}`);
    for (const [id, n] of Object.entries(u.inv)) if (!ITEMS[id] || n < 1 || !Number.isInteger(n)) problems.push(`${who} has ${n} ${id}`);
    for (const [t, h] of Object.entries(u.stocks)) if (h.shares < 1 || h.cost < 0) problems.push(`${who} holds ${h.shares} ${t} at cost ${h.cost}`);
    if (u.crime.heat < 0 || u.crime.heat > 5) problems.push(`${who} heat ${u.crime.heat}`);
    if (u.bj) {
      const dealt = [...u.bj.cards, ...u.bj.dealer];
      if (!Number.isInteger(u.bj.bet) || u.bj.bet < 10 || new Set(dealt).size !== dealt.length || dealt.length < 4 || dealt.includes(undefined)) problems.push(`${who} hand ${JSON.stringify(u.bj)}`);
    }
    if (names[who.toLowerCase()] !== u.id) problems.push(`${who} not in name index`);
    if (u.coupleId && ![couples[u.coupleId]?.a, couples[u.coupleId]?.b].includes(u.id)) problems.push(`${who} dangling couple`);
    if (u.teamId && !teams[u.teamId]?.members.includes(u.id)) problems.push(`${who} dangling team`);
    if (u.employer && !users[u.employer]?.business?.staff.some((s) => s.userId === u.id)) problems.push(`${who} dangling job`);
    if (u.business) {
      if (u.business.treasury < 0) problems.push(`${who} business treasury ${u.business.treasury}`);
      for (const s of u.business.staff) if (s.userId && users[s.userId]?.employer !== u.id) problems.push(`${who} employs a stranger`);
    }
  }
  for (const [name, id] of Object.entries(names)) if (!users[id]) problems.push(`name ${name} points nowhere`);
  for (const c of Object.values(couples)) {
    if (c.joint < 0 || c.love < 0 || c.love > 100) problems.push(`couple joint ${c.joint} love ${c.love}`);
    for (const id of [c.a, c.b]) if (users[id]?.coupleId !== c.id) problems.push("couple with a missing partner");
  }
  for (const t of Object.values(teams)) {
    if (t.bank < 0) problems.push(`team bank ${t.bank}`);
    if (!t.members.includes(t.leader) || t.officers.some((id) => !t.members.includes(id))) problems.push(`team ${t.name} ranks`);
    for (const id of t.members) if (users[id]?.teamId !== t.id) problems.push(`team ${t.name} has a ghost`);
  }
  const signedUp = [];
  for (const kind of ["robberies", "bankHeists"]) {
    for (const [chat, h] of Object.entries((await db.raw().get(C.WORLD, kind)) || {})) {
      signedUp.push(...h.crew);
      if (h.chat !== chat || h.crew[0] !== h.leader || h.crew.length > (h.seats || Infinity) || h.crew.includes(h.target)) problems.push(`${kind} ${JSON.stringify(h)}`);
    }
  }
  if (new Set(signedUp).size !== signedUp.length) problems.push("someone is in two crews at once");
  assert.deepStrictEqual(problems, []);
}

/** Play a blackjack command with the next cards decided in advance. */
function scripted(p) {
  return {
    async play(cards, text, pattern, wallet) {
      const real = core.pick;
      core.pick = (list) => { const card = cards.shift(); assert.ok(list.includes(card), `${card} was dealt twice`); return card; };
      try { has(await say(p, text), pattern); } finally { core.pick = real; }
      assert.strictEqual((await acc(p)).wallet, wallet, text);
      skip(6000);
    },
  };
}

// ── Runner ───────────────────────────────────────────────────────────────
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const has = (text, pattern) => assert.match(text, pattern);

test("register: guard, validation, uniqueness", async () => {
  has(await say(ann, ".bal"), /not in the economy yet/);
  has(await say(ann, ".register x"), /3–16 characters/);
  has(await say(ann, ".register 5000"), /looks like an amount/);
  has(await say(ann, ".register Ann"), /Welcome, Ann/);
  has(await say(bob, ".register ann"), /taken/);
  for (const [p, n] of [[bob, "bob"], [cat, "cat"], [dan, "dan"], [eve, "eve"]]) has(await say(p, `.register ${n}`), /Welcome/);
  has(await say(ann, ".register again"), /already in/);
  assert.strictEqual((await acc(ann)).wallet, 500);
});

test("the same person is one account in phone- and LID-addressed groups", async () => {
  has(await say(ann, ".bal", { chat: LID_GROUP }), /\*Ann\*/);
  has(await say(ann, ".bal {bob}", { chat: LID_GROUP }), /\*bob\*/);
  assert.strictEqual(await db.raw().get(C.IDS, ann.lid), (await acc(ann)).id);
});

test("give: 2% fee, limits, and a big amount is never read as a phone number", async () => {
  await patch(ann, (u) => { u.wallet = 10_000_000; });
  has(await say(ann, ".give {bob} 1000"), /₲980/);
  assert.strictEqual((await acc(bob)).wallet, 1480);
  has(await say(ann, ".give {bob} 5000000"), /₲4,900,000/);
  has(await say(ann, ".give bob 1k"), /₲980/);
  has(await say(ann, ".give {ann} 5"), /That's you/);
  has(await say(cat, ".give {bob} 501"), /more than you have/);
  has(await say(cat, ".give {bob} -5"), /How much/);
});

test("concurrent commands can't spend the same coins twice", async () => {
  await patch(cat, (u) => { u.wallet = 1000; });
  await patch(dan, (u) => { u.wallet = 0; });
  await Promise.all(Array.from({ length: 10 }, () => say(cat, ".give {dan} 1000")));
  assert.strictEqual((await acc(dan)).wallet, 980);
  const paid = (await acc(cat)).ledger.filter((l) => l.a === -1000);
  assert.strictEqual(paid.length, 1);
});

test("daily, weekly, work: payouts, cooldowns, streak", async () => {
  has(await say(eve, ".daily"), /Daily claimed/);
  has(await say(eve, ".daily"), /already claimed today/);
  skip(25 * HOUR);
  has(await say(eve, ".daily"), /Streak: \*2\*/);
  skip(3 * DAY);
  has(await say(eve, ".daily"), /Streak: \*1\*/);
  has(await say(eve, ".weekly"), /Weekly reward/);
  has(await say(eve, ".work"), /don't have a job yet.*Dog Walker/s); // and no cooldown for asking
  has(await say(eve, ".job"), /Dog Walker\* — ₲130–₲190\n.*Astronaut.*🔒 level 40/s);
  has(await say(eve, ".job pilot"), /needs level \*30\*/);
  has(await say(eve, ".job wizard"), /no job called/);
  has(await say(eve, ".job 99"), /no job called/);
  has(await say(eve, ".job 1"), /now a \*Dog Walker\*/);
  const paid = async (text) => { const before = (await acc(eve)).wallet; has(await say(eve, text), /earned/); return (await acc(eve)).wallet - before; };
  assert.ok((await paid(".work")) > 0);
  has(await say(eve, ".work"), /still tired.*(1m|2m)/s);
  skip(2 * MIN);
  has(await say(eve, ".job street musician"), /now a \*Street Musician\*/);
  has(await say(eve, ".work"), /🎸 \*Street Musician\*/);
  // Losing the level loses the job, until another is picked.
  await patch(eve, (u) => { u.job = "pilot"; u.cd.work = 0; });
  has(await say(eve, ".work"), /need level \*30\*/);
  await say(eve, ".job dog");
  // Coffee adds a quarter to every shift while it lasts.
  const shift = async () => { await patch(eve, (u) => { u.cd.work = 0; u.quests = null; u.effects = u.effects.coffee ? { coffee: u.effects.coffee } : {}; }); await say(eve, ".quests"); await patch(eve, (u) => { u.quests.list.forEach((q) => { q.done = true; }); u.quests.bonus = true; }); return withDice(0.5, () => paid(".work")); };
  const plain = await shift();
  await patch(eve, (u) => { u.inv.coffee = 1; });
  has(await say(eve, ".items use coffee"), /25% more for \*30m\*/);
  assert.ok((await shift()) > plain * 1.15);
  skip(31 * MIN);
  assert.ok(!/Coffee — /.test(await say(eve, ".items")));
  for (const c of ["fish", "hunt", "mine"]) {
    has(await say(eve, `.${c}`), /found/);
    has(await say(eve, `.${c}`), /need a breather.*(4m 5\ds|5m)/s);
  }
  skip(5 * MIN);
  for (const c of ["fish", "hunt", "mine"]) has(await say(eve, `.${c}`), /found/);
  has(await say(eve, ".quests"), /Today's quests/);
});

test("bank: deposit cap, interest, statement", async () => {
  await patch(bob, (u) => { u.wallet = 100_000; u.bank = 0; u.uses = 0; });
  has(await say(bob, ".personaldeposit all"), /₲25,000.*fills your bank/s);
  has(await say(bob, ".withdraw 5k"), /₲5,000/);
  skip(2 * DAY);
  has(await say(bob, ".interest"), /Collected/);
  has(await say(bob, ".statement"), /Bank interest/);
});

test("loan: limit, repayment, and overdue collection", async () => {
  await patch(cat, (u) => { u.wallet = 0; u.bank = 0; });
  has(await say(cat, ".loan 1m"), /most the bank will lend/);
  has(await say(cat, ".loan 2000"), /in your wallet/);
  has(await say(cat, ".loan 100"), /You owe/);
  await patch(cat, (u) => { u.wallet = 100; });
  skip(8 * DAY);
  has(await say(cat, ".bank"), /overdue/);
  const after = await acc(cat);
  assert.strictEqual(after.wallet, 0);
  assert.ok(after.loan.owed > 0 && after.credit < 600);
  await patch(cat, (u) => { u.wallet = 100_000; });
  has(await say(cat, ".repay all"), /fully repaid/);
});

test("shop, items and trades", async () => {
  await patch(ann, (u) => { u.wallet = 500_000; u.uses = 500; });
  has(await say(ann, ".dailyshop"), /Engagement Ring/);
  has(await say(ann, ".buydaily ring"), /Bought/);
  has(await say(ann, ".buydaily 99"), /isn't on the shelf/);
  has(await say(ann, ".blackmarket"), /Black market/);
  await patch(ann, (u) => { u.inv.coffee = 1; u.inv.rose = 3; });
  has(await say(ann, ".items use coffee"), /Wide awake/);
  has(await say(ann, ".items sell rose"), /Sold/);
  await patch(bob, (u) => { u.inv = { diamond: 1 }; u.wallet = 0; });
  has(await say(ann, ".trade {bob} 1000, 2 rose for diamond"), /Trade offer/);
  has(await say(bob, ".trade accept"), /Trade done/);
  assert.deepStrictEqual([(await acc(bob)).inv, (await acc(bob)).wallet, (await acc(ann)).inv.diamond], [{ rose: 2 }, 1000, 1]);
  has(await say(ann, ".trade {bob} 1 for 999999"), /doesn't have/);
});

test("auction: a rich bidder, a poor one, or nobody", async () => {
  const { BIDDERS } = require("../src/economy/data");
  const hammer = (dice) => withDice(dice, async () => core.runAfters(await core.exclusive(world.runTick)));
  const sell = async (dice) => {
    await patch(ann, (u) => { u.inv = { diamond: 1 }; u.wallet = 0; });
    has(await say(ann, ".auction diamond"), /auctioning 💎 Diamond, worth \*₲12,000\*/);
    assert.strictEqual((await acc(ann)).inv.diamond, undefined);
    has(await say(ann, ".auctions"), /Diamond — worth/);
    skip(61_000);
    await hammer(dice);
    return outbox.at(-1).text;
  };
  has(await sell(0.1), /RICH BIDDER.*₲15,120.*126% of what it's worth/s);
  assert.strictEqual((await acc(ann)).wallet, 15_120);
  has(await sell(0.5), /Sold….*₲4,200.*35% of what it's worth/s);
  assert.strictEqual((await acc(ann)).wallet, 4200);
  has(await sell(0.9), /No takers/);
  assert.deepStrictEqual([(await acc(ann)).wallet, (await acc(ann)).inv], [0, { diamond: 1 }]);
  assert.deepStrictEqual(await db.raw().get(C.WORLD, "auctions"), {});
  has(await say(ann, ".auction"), /rich one.*poor one.*Nobody/s);
  has(await say(ann, ".auction diamond 8000 12"), /ignored the number/);
  has(await say(ann, ".auction diamond"), /don't have a Diamond/);
  skip(61_000);
  await hammer(0.9);

  // Buying from the shop at its very cheapest to auction it must lose on average.
  const sales = BIDDERS.filter((b) => b.pays);
  const average = sales.reduce((sum, b) => sum + (b.weight * (b.pays[0] + b.pays[1])) / 2, 0) / sales.reduce((sum, b) => sum + b.weight, 0);
  assert.ok(average > 0.45 && average < 0.8 * 0.85, `an auction sale averages ${average}`);
});

test("auctions from before still finish between the players", async () => {
  const [seller, bidder] = [await acc(ann), await acc(dan)];
  const old = (id, top) => ({ id, seller: seller.id, item: "diamond", qty: 1, start: 1000, top, ends: Date.now() + 1000, chat: GROUP });
  await patch(dan, (u) => { u.inv = {}; });
  await patch(ann, (u) => { u.inv = {}; u.wallet = 0; });
  await db.raw().set(C.WORLD, "auctions", { 901: old("901", { by: bidder.id, amount: 2000 }), 902: old("902", null) });
  has(await say(cat, ".auctions"), /top bid \*₲2,000\*/);
  skip(2000);
  await withDice(0.5, async () => core.runAfters(await core.exclusive(world.runTick)));
  // The winner gets the item for their bid; the one nobody bid on goes back, not to a bot.
  assert.deepStrictEqual([(await acc(dan)).inv, (await acc(ann)).inv, (await acc(ann)).wallet], [{ diamond: 1 }, { diamond: 1 }, 1900]);
});

test("business: create, hire a player, payroll, upgrade, close", async () => {
  await patch(ann, (u) => { u.wallet = 200_000; });
  has(await say(ann, ".business create lemonade Sour Power"), /is open/);
  has(await say(ann, ".business hire {eve}"), /wants to hire you/);
  has(await say(eve, ".accept"), /now works at/);
  has(await say(ann, ".business hire"), /Hired/);
  has(await say(ann, ".business hire"), /fits 2 staff/);
  has(await say(ann, ".business fund 10k"), /₲10,000/);
  skip(10 * HOUR);
  has(await say(ann, ".business collect"), /Collected/);
  const eveBefore = (await acc(eve)).wallet;
  has(await say(ann, ".business payroll"), /Payroll done/);
  assert.ok((await acc(eve)).wallet > eveBefore);
  has(await say(ann, ".business upgrade"), /level \*2\*/);
  has(await say(eve, ".business"), /You work at/);
  has(await say(ann, ".business close confirm"), /is closed/);
  assert.strictEqual((await acc(eve)).employer, null);
});

test("property: buy, rent, storms, insurance, sell", async () => {
  await patch(ann, (u) => { u.wallet = 500_000; });
  has(await say(ann, ".buyprop shack"), /is yours/);
  await patch(ann, (u) => { u.cd.daily = 0; });
  skip(DAY + MIN);
  has(await say(ann, ".daily"), /Rent collected/);
  await patch(ann, (u) => { u.props[0].cond = 60; });
  has(await say(ann, ".properties repair 1"), /as good as new/);
  has(await say(ann, ".insure 1"), /insured for/);
  const covered = structuredClone(await acc(ann));
  const bare = structuredClone(covered);
  bare.props[0].insuredUntil = 0;
  const from = Date.now();
  let hits = 0;
  for (let i = 1; i <= 28; i++) {
    hits += world.applyStorms(bare, from + i * 6 * HOUR).length;
    if (i <= 26) assert.strictEqual(world.applyStorms(covered, from + i * 6 * HOUR).length, 0);
  }
  assert.ok(hits >= 0 && bare.props[0].cond >= 20);
  has(await say(ann, ".sellprop 1"), /Sold/);
});

test("stocks and bonds", async () => {
  await patch(ann, (u) => { u.wallet = 100_000; });
  has(await say(ann, ".stocks"), /GOON/);
  has(await say(ann, ".buystock goon 10"), /Bought \*10 GOON\*/);
  has(await say(ann, ".buystock kope 20000"), /10,000 shares/);
  has(await say(ann, ".sellstock goon 11"), /only hold/);
  skip(5 * HOUR);
  has(await say(ann, ".portfolio"), /GOON/);
  has(await say(ann, ".sellstock goon all"), /Sold/);
  has(await say(ann, ".treasury buy 5000"), /Bond bought/);
  has(await say(ann, ".treasury redeem"), /matures/);
  skip(8 * DAY);
  has(await say(ann, ".treasury redeem"), /paid out/);
});

test("love: the whole ladder, then a child", async () => {
  await patch(ann, (u) => { u.wallet = 200_000; u.inv.ring = 1; });
  has(await say(ann, ".date {bob}"), /asking you on a date/);
  has(await say(cat, ".accept"), /Nobody has asked/);
  has(await say(bob, ".accept"), /first date/);
  has(await say(cat, ".date {ann}"), /already taken/);
  has(await say(ann, ".engage"), /You need \*25\* love/);
  has(await say(bob, ".date"), /next one in \*(5m|4m 5\ds)\*/);
  has(await say(ann, ".love"), /love\n/);
  has(await say(ann, ".love"), /knows you love them.*(5m|4m 5\ds)/s);
  has(await say(bob, ".love"), /love\n/); // each partner has their own clock
  skip(5 * MIN + 1000);
  has(await say(ann, ".love"), /love\n/);
  has(await say(ann, ".date"), /asking you on a date/);
  has(await say(bob, ".accept"), /lovely date/);
  has(await say(cat, ".kiss"), /You're single/);
  has(await say(cat, ".makelove"), /You're single/);
  has(await say(ann, ".kiss"), /💋.*love\n/);
  has(await say(ann, ".kiss"), /Save some for later.*(5m|4m 5\ds)/s);
  has(await say(bob, ".kiss"), /💋/);
  const before = (await couple(ann)).love;
  has(await say(ann, ".makelove"), /dimming the lights.*\.accept.*\.deny/s);
  assert.strictEqual((await couple(ann)).love, before); // nothing happens without a yes
  has(await say(bob, ".deny"), /./);
  has(await say(bob, ".accept"), /Nobody has asked/);
  await say(ann, ".makelove");
  has(await say(bob, ".accept"), /The rest is private/);
  assert.ok((await couple(ann)).love > before);
  has(await say(bob, ".makelove"), /catch your breath.*(5m|4m 5\ds)/s);
  const c = structuredClone(await couple(ann));
  c.love = 90;
  await db.raw().set(C.COUPLES, c.id, c);
  has(await say(ann, ".marry"), /you need to be \*engaged\*/);
  await say(ann, ".engage");
  has(await say(bob, ".accept"), /official/);
  has(await say(ann, ".jointbalance"), /open once you're \*engaged\*/);
  await say(ann, ".propose");
  has(await say(bob, ".accept"), /said YES/);
  assert.strictEqual((await acc(ann)).inv.ring, undefined);
  await say(ann, ".marry");
  has(await say(bob, ".accept"), /Just married/);
  has(await say(ann, ".certificate"), /MARRIAGE/);
  has(await say(ann, ".trip"), /One trip every 5m/);
  has(await say(ann, ".trip beach"), /Beach/);
  has(await say(ann, ".trip picnic"), /just got back from a trip.*(5m|4m 5\ds)/s);
  has(await say(ann, ".gift chocolate"), /don't have/);
  has(await say(ann, ".havechild Zed"), /need a home/);
  await patch(ann, (u) => { u.wallet = 200_000; });
  await say(ann, ".buyprop shack");
  has(await say(ann, ".havechild Zed"), /raise a child/);
  has(await say(bob, ".accept"), /Welcome to the world, \*Zed\*/);
  has(await say(bob, ".family"), /Zed/);
  has(await say(ann, ".havechild Kim"), /family just grew.*(5m|4m 5\ds)/s);

  // Nothing a couple does makes them wait more than five minutes.
  skip(5 * MIN + 1000);
  has(await say(ann, ".trip picnic"), /Picnic/);
  has(await say(ann, ".adopt Kim"), /new home/);
  has(await say(ann, ".adopt Lee"), /still processing.*(5m|4m 5\ds)/s);
  has(await say(ann, ".havechild Lee"), /raise a child/);
  has(await say(bob, ".deny"), /./);
  const kids = structuredClone(await couple(ann));
  kids.children = kids.children.filter((k) => k.name === "Zed");
  await db.raw().set(C.COUPLES, kids.id, kids);
});

test("joint account: free under the limit, approval above it", async () => {
  has(await say(ann, ".jointdeposit 100k"), /Joint balance: \*₲100,000\*/);
  has(await say(ann, ".jointwithdraw 3000"), /withdrew/);
  has(await say(ann, ".jointwithdraw 3000"), /needs you both/);
  has(await say(ann, ".approve"), /own request/);
  has(await say(bob, ".approve"), /withdrew \*₲3,000\*/);
  has(await say(bob, ".jointpay {cat} 20000"), /needs you both/);
  has(await say(ann, ".deny"), /was denied/);
  has(await say(ann, ".buyprop shack joint"), /needs you both/);
  has(await say(bob, ".approve"), /yours, together/);
  has(await say(ann, ".jointassets"), /Beach Shack/);
  has(await say(ann, ".jointsettings limit 50k"), /raise the daily limit/);
  has(await say(bob, ".approve"), /₲50,000/);
  has(await say(ann, ".sellprop joint 1"), /sell your joint/);
  has(await say(bob, ".approve"), /went to the joint account/);
});

test("teams: create, invite, fund, build, promote, leave", async () => {
  await patch(cat, (u) => { u.wallet = 200_000; });
  has(await say(cat, ".teamup create The Cats"), /is born/);
  has(await say(cat, ".teamup invite {dan}"), /invited you/);
  has(await say(eve, ".teamup accept The Cats"), /No invite/);
  has(await say(dan, ".teamup accept"), /joined/);
  has(await say(dan, ".teamup withdraw 5"), /Only the leader/);
  has(await say(cat, ".teamup fund 60k"), /₲60,000/);
  has(await say(cat, ".teamup build clubhouse"), /is building/);
  has(await say(cat, ".teamup project clubhouse"), /ready in/);
  skip(7 * HOUR);
  has(await say(cat, ".teamup assets"), /✅ built/);
  await say(cat, ".teamup promote {dan}");
  has(await say(cat, ".teamup promote {dan} leader"), /now leads/);
  has(await say(cat, ".teamup leave"), /left/);
  has(await say(dan, ".teamup top"), /The Cats/);
});

test("crime: protection, success, failure, court", async () => {
  await patch(eve, (u) => { u.uses = 500; u.wallet = 50_000; u.crime.heat = 0; });
  await patch(dan, (u) => { u.uses = 0; u.wallet = 40_000; });
  has(await say(eve, ".steal {dan}"), /still protected/);
  await patch(dan, (u) => { u.uses = 500; u.inv = { padlock: 1 }; });
  has(await say(eve, ".confirm"), /haven't planned/);
  has(await say(eve, ".steal {dan}"), /Chance of success/);
  has(await say(eve, ".confirm"), /padlock held/);
  skip(7 * HOUR);
  await say(eve, ".steal {dan}");
  has(await withDice(0.01, () => say(eve, ".confirm")), /It worked/);
  assert.ok((await acc(dan)).wallet < 40_000);
  has(await say(eve, ".steal {dan}"), /Lie low/);
  has(await say(dan, ".court {eve}"), /in session/);
  has(await say(eve, ".verdict innocent"), /party to this case/);
  has(await say(cat, ".verdict guilty"), /votes \*guilty\*/);
  const before = (await acc(dan)).wallet;
  skip(6 * MIN);
  await core.runAfters(await core.exclusive(world.runTick));
  has(outbox.at(-1).text, /GUILTY/);
  assert.ok((await acc(dan)).wallet > before);
  has(await say(dan, ".court {eve}"), /no case/);
  skip(7 * HOUR);
  await say(eve, ".mug {dan}");
  has(await withDice(0.99, () => say(eve, ".confirm")), /Busted/);
  has(await say(eve, ".crimeprofile"), /record/);
  has(await say(ann, ".steal {bob}"), /own partner/);
});

test("coin flip: double or nothing, within limits", async () => {
  await patch(eve, (u) => { u.wallet = 1000; });
  const treasury = async () => (await db.raw().get(C.WORLD, "state")).treasury;
  has(await withDice(0.1, () => say(eve, ".flip 400")), /HEADS.*called heads.*doubled it: \*\+₲400/s);
  assert.strictEqual((await acc(eve)).wallet, 1400);
  has(await say(eve, ".flip 400"), /still spinning/);
  skip(6000);
  const before = await treasury();
  has(await withDice(0.9, () => say(eve, ".flip tails 400")), /HEADS.*called tails.*lost \*₲400/s);
  assert.deepStrictEqual([(await acc(eve)).wallet, await treasury()], [1000, before + 400]);
  skip(6000);
  has(await say(eve, ".flip 1001"), /more than you have/);
  has(await say(eve, ".flip 5"), /smallest bet/);
  has(await say(eve, ".flip"), /How much/);
  has(await say(eve, ".flip -5"), /How much/);
  // No cap: the whole wallet can ride on one flip.
  await patch(eve, (u) => { u.wallet = 1_000_000_000; });
  has(await withDice(0.1, () => say(eve, ".flip 300m")), /doubled it: \*\+₲300,000,000/);
  skip(6000);
  has(await withDice(0.9, () => say(eve, ".flip all")), /lost \*₲1,300,000,000/);
  assert.strictEqual((await acc(eve)).wallet, 0);
});

test("blackjack: every way a hand can end", async () => {
  const deal = (cards, dealer, bet = 100, wallet = 1000) => patch(eve, (u) => { u.wallet = wallet; u.bj = { bet, cards, dealer }; });
  const ends = async (text, pattern, wallet, dice = 0) => {
    has(await withDice(dice, () => say(eve, text)), pattern);
    const u = await acc(eve);
    assert.deepStrictEqual([u.wallet, u.bj], [wallet, undefined], text);
  };
  await deal(["K♠", "Q♠"], ["9♥", "9♦"]);
  await ends(".stand", /You win!.*\+₲100/s, 1200);
  await deal(["K♠", "8♠"], ["10♥", "8♦"]);
  await ends(".bj stand", /Push/, 1100);
  await deal(["K♠", "7♠"], ["10♥", "8♦"]);
  await ends(".stand", /Dealer wins.*−₲100/s, 1000);
  await deal(["K♠", "2♠"], ["10♥", "6♦"]);
  await ends(".stand", /Dealer busts/, 1200, 0.99);
  await deal(["K♠", "6♠"], ["10♥", "8♦"]);
  await ends(".hit", /Bust!/, 1000, 0.99);
  await deal(["5♠", "6♠"], ["10♥", "8♦"]);
  await ends(".double", /You win!.*\+₲200/s, 1300, 0.99);
  await deal(["A♠", "6♠"], ["10♥", "8♦"]);
  has(await withDice(0.99, () => say(eve, ".hit")), /\*17\*.*\.hit/s); // the ace drops to 1
  has(await say(eve, ".double"), /first two cards/);
  has(await say(eve, ".bj 500"), /still in a hand/);
  await deal(["5♠", "6♠"], ["10♥", "8♦"], 100, 50);
  has(await say(eve, ".double"), /₲50.*short/s);
  await patch(eve, (u) => { delete u.bj; u.wallet = 1000; });
  has(await say(eve, ".hit"), /not in a hand/);
  await patch(eve, (u) => { u.wallet = 1_000_000; });
  has(await say(eve, ".bj 300k"), /table limit is \*₲250,000/);
  await patch(eve, (u) => { u.wallet = 1000; });

  // Dealt from the deck: A, 2, 3, 4 with the dice at zero.
  has(await withDice(0, () => say(eve, ".bj 100")), /Dealer: 2♠  🂠\nYou: A♠  3♠  → \*14\*/);
  assert.strictEqual((await acc(eve)).wallet, 900);
  await patch(eve, (u) => { delete u.bj; });
  skip(6000);
  const { play } = scripted(eve);
  await play(["A♠", "9♥", "K♠", "7♦"], ".bj 100", /BLACKJACK.*\+₲150/s, 1050);
  await play(["A♠", "A♥", "K♠", "K♦"], ".bj 100", /Push/, 1050);
  await play(["9♠", "A♥", "K♠", "K♦"], ".bj 100", /dealer has blackjack.*−₲100/s, 950);
});

test("always in stock: cars, weapons and homes by name", async () => {
  await patch(cat, (u) => { u.wallet = 20_000_000; u.inv = {}; u.props = []; });
  has(await say(cat, ".shop"), /Always in stock/);
  has(await say(cat, ".cars"), /Ferrari.*Lamborghini.*Bugatti/s);
  has(await say(cat, ".weapons"), /Shotgun.*Rifle.*Grenade/s);
  has(await say(cat, ".properties"), /Hillside Villa.*Beachfront Villa.*Grand Mansion.*Luxury Yacht/s);
  has(await say(cat, ".buy ferrari"), /Bought 🏎️ Ferrari/);
  has(await say(cat, ".cars"), /Ferrari — [^\n]* ✅/);
  has(await say(cat, ".buy ferrari"), /all you need/);
  has(await say(cat, ".buy grenade 3"), /Grenade ×3/);
  has(await say(cat, ".buy yacht"), /Luxury Yacht\* is yours/);
  has(await say(cat, ".buy grand mansion"), /Grand Mansion\* is yours/);
  has(await say(cat, ".buy lockpick"), /isn't on the shelf/);
  has(await say(cat, ".items"), /Ferrari.*Grenade ×3/s);
  const u = await acc(cat);
  assert.deepStrictEqual([u.inv, u.props.map((p) => p.type)], [{ ferrari: 1, grenade: 3 }, ["yacht", "mansion"]]);
});

test("robbery: the car limits the crew, the loot is split, nothing is minted", async () => {
  const crew = [cat, dan, eve];
  const ready = async (car) => {
    for (const p of [...crew, ann]) await patch(p, (u) => {
      Object.assign(u, { uses: 500, wallet: 10_000, bank: 0, cd: {}, inv: {}, effects: {}, bj: undefined, interest: 0, quests: null });
      u.crime.heat = 0;
      u.crime.claims = {};
    });
    await patch(ann, (u) => { u.wallet = 100_000; u.bank = 100_000; });
    if (car) await patch(cat, (u) => { u.inv[car] = 1; });
  };
  const held = async () => {
    let sum = (await db.raw().get(C.WORLD, "state")).treasury;
    for (const p of [...crew, ann]) { const u = await acc(p); sum += u.wallet + u.bank; }
    return sum;
  };

  // On foot there's room for one other.
  await ready();
  has(await say(cat, ".join"), /nothing to join/);
  has(await say(cat, ".rob {ann} van"), /don't have a Getaway Van/);
  has(await say(cat, ".rob {ann}"), /ROBBERY!.*on foot\* — 2 seats/s);
  has(await say(ann, ".join"), /coming for \*you\*/);
  has(await say(bob, ".join"), /own partner/);
  has(await say(cat, ".rob go"), /at least 2/);
  has(await say(dan, ".join"), /is in!.*car is full/s);
  has(await say(eve, ".join"), /No room/);
  has(await say(dan, ".rob cancel"), /Only the driver/);
  has(await say(dan, ".rob leave"), /got out/);
  has(await say(eve, ".join"), /is in!/);
  has(await say(cat, ".rob cancel"), /called off/);
  has(await say(cat, ".rob {ann}"), /only just planned/);

  // A sedan takes all three, and it goes off by itself when the time is up.
  await ready("sedan");
  await patch(dan, (u) => { u.inv = { grenade: 1 }; });
  await patch(eve, (u) => { u.inv = { rifle: 1 }; });
  has(await say(cat, ".rob {ann}"), /Family Sedan\* — 4 seats/);
  await say(dan, ".join");
  has(await say(eve, ".join", { chat: LID_GROUP }), /nothing to join/);
  has(await say(eve, ".join"), /3\/4.*Rifle.*1 seat left/s);
  has(await say(eve, ".join"), /already in the crew/);
  has(await say(dan, ".rob {bob}", { chat: LID_GROUP }), /already in a crew/);
  let before = await held();
  skip(2 * MIN + 1000);
  await withDice(0.2, async () => core.runAfters(await core.exclusive(world.runTick)));
  has(outbox.at(-1).text, /got away with it.*Each of the 3/s);
  const [c, d, e, a] = [await acc(cat), await acc(dan), await acc(eve), await acc(ann)];
  const share = c.wallet - 10_000;
  assert.ok(share > 5000);
  assert.deepStrictEqual([d.wallet, e.wallet, 200_000 - a.wallet - a.bank], [10_000 + share, 10_000 + share, share * 3]);
  assert.strictEqual(await held(), before);
  assert.deepStrictEqual([c.inv, d.inv, e.inv], [{ sedan: 1 }, {}, { rifle: 1 }]); // only the grenade is spent
  has(await say(eve, ".rob {ann}"), /Lie low/);
  has(await say(ann, ".court {dan}"), /armed robbery/);
  skip(6 * MIN);
  await core.runAfters(await core.exclusive(world.runTick));

  // Caught: everyone is fined, half goes to the victim, and weapons are gone.
  await ready("sedan");
  await patch(eve, (u) => { u.inv = { rifle: 1 }; });
  await say(cat, ".rob {ann}");
  await say(eve, ".join");
  before = await held();
  has(await withDice(0.99, () => say(cat, ".rob go")), /Busted!.*Lost: 🎯 Rifle/s);
  assert.strictEqual(await held(), before);
  assert.deepStrictEqual([(await acc(eve)).wallet, (await acc(ann)).wallet, (await acc(eve)).inv, (await acc(cat)).inv], [9000, 101_000, {}, { sedan: 1 }]);
  await patch(dan, (u) => { u.inv = {}; });
  has(await say(dan, ".rob {ann}"), /police are still outside/);

  // Anything that changes before the off counts: a guard, an empty car, a sold car.
  await ready("sedan");
  await say(cat, ".rob {ann}");
  await say(dan, ".join");
  await patch(ann, (u) => { u.effects.guard = Date.now() + HOUR; });
  has(await say(cat, ".rob go"), /robbery is off.*bodyguard/s);
  assert.strictEqual((await acc(ann)).wallet, 100_000);
  await ready("sedan");
  await say(cat, ".rob {ann}");
  await say(dan, ".join");
  await say(cat, ".items sell sedan");
  has(await say(cat, ".rob go"), /no longer has the Family Sedan/);
  await ready("sedan");
  await say(cat, ".rob {ann}");
  skip(3 * MIN);
  await core.runAfters(await core.exclusive(world.runTick));
  has(outbox.at(-1).text, /Nobody got in/);
  assert.deepStrictEqual(await db.raw().get(C.WORLD, "robberies"), {});
});

test("bank heist: supplies, split, jail, bail, one a day", async () => {
  const everyone = [ann, bob, cat, dan, eve];
  const ready = async () => {
    for (const p of everyone) await patch(p, (u) => {
      Object.assign(u, { uses: 500, wallet: 50_000, bank: 0, cd: {}, inv: {}, effects: {}, quests: null });
      u.crime.heat = 0;
      delete u.jail;
    });
  };
  const wallets = async () => Promise.all(everyone.map(async (p) => (await acc(p)).wallet));

  await ready();
  has(await say(cat, ".supplies"), /Walkie-Talkies.*Blueprints.*Power Drill.*Hacking Kit.*Thermite/s);
  await patch(dan, (u) => { u.uses = 0; });
  has(await say(dan, ".heist"), /level 3/);
  const start = await say(cat, ".heist");
  has(start, /BANK HEIST!.*₲500,000.*❌ 🛠️ Power Drill \+4% — \*\.buy drill\*.*success: \*50%\*.*starts in \*3m\*/s);
  has(await say(cat, ".heist go"), /at least 2/);
  has(await say(cat, ".rob {ann}"), /bank heist is being planned/);
  has(await say(dan, ".join"), /level 3/);
  has(await say(eve, ".join"), /is in!.*success: \*50%\*/s);
  has(await say(eve, ".join"), /already in the crew/);
  has(await say(eve, ".rob {ann}", { chat: LID_GROUP }), /already in a crew/);
  has(await say(eve, ".heist", { chat: LID_GROUP }), /already in a crew/);
  has(await say(eve, ".heist cancel"), /Only whoever planned it/);
  has(await say(ann, ".join"), /is in!/);
  has(await say(ann, ".heist leave"), /backed out/);
  await say(ann, ".join");

  // Shopping while the clock runs: one of each counts, and only one is used up.
  for (const item of ["radio", "blueprints", "drill", "hacking kit"]) has(await say(eve, `.buy ${item}`), /Bought/);
  await say(cat, ".buy drill");
  await say(ann, ".buy thermite");
  await patch(ann, (u) => { u.inv.pistol = 1; u.inv.scooter = 1; });
  has(await say(cat, ".heist"), /✅ 🧨 Thermite _\(\w+\)_.*✅ 🚗 Getaway car.*Armed: 1.*success: \*77%\*/s);
  let before = await wallets();
  skip(3 * MIN + 1000);
  await withDice(0.76, async () => core.runAfters(await core.exclusive(world.runTick)));
  has(outbox.at(-1).text, /VAULT IS EMPTY.*₲166,666\* each.*Used up/s);
  let after = await wallets();
  assert.deepStrictEqual(after.map((n, i) => n - before[i]), [166_666, 0, 166_666, 0, 166_666]);
  assert.deepStrictEqual([(await acc(cat)).inv, (await acc(eve)).inv, (await acc(ann)).inv], [{}, { drill: 1 }, { pistol: 1, scooter: 1 }]);
  has(await say(cat, ".heist"), /done a heist already.*23h 5\dm|done a heist already.*1d/s);
  has(await say(bob, ".heist"), /BANK HEIST/); // the others still have theirs
  has(await say(eve, ".join"), /done a heist already/);
  has(await say(bob, ".heist cancel"), /called off/);
  has(await say(bob, ".heist"), /only just planned/);

  // Nobody joins: off, and the day's heist isn't spent.
  await ready();
  await say(cat, ".heist");
  skip(4 * MIN);
  await core.runAfters(await core.exclusive(world.runTick));
  has(outbox.at(-1).text, /heist is off.*nobody robs a bank alone/s);
  assert.strictEqual((await acc(cat)).cd.heist, undefined);
  skip(10 * MIN);

  // Caught: jail for everyone, and out by bail, a friend, or time.
  await say(cat, ".heist");
  await say(dan, ".join");
  await say(eve, ".join");
  before = await wallets();
  has(await withDice(0.99, () => say(cat, ".heist go")), /BUSTED!.*going to jail.*\*15m\*.*₲5,000/s);
  assert.deepStrictEqual(await wallets(), before);
  await patch(cat, (u) => { u.job = "dogwalker"; });
  for (const c of ["work", "fish", "beg", "flip 100", "bj 100", "steal {bob}", "rob {bob}", "heist", "join"]) has(await say(cat, `.${c}`), /in jail for another \*1[45]m/);
  has(await say(cat, ".bal"), /50,000/);
  has(await say(cat, ".bail"), /paid \*₲5,000\* bail/);
  has(await say(cat, ".bail"), /not in jail/);
  has(await say(cat, ".work"), /earned/);
  has(await say(bob, ".bail {dan}"), /get @\d+ out of jail/);
  has(await say(dan, ".fish"), /found/);
  assert.strictEqual((await acc(bob)).wallet, 45_000);
  await patch(eve, (u) => { u.wallet = 100; });
  has(await say(eve, ".bail"), /short/);
  skip(15 * MIN);
  has(await say(eve, ".fish"), /found/);
  skip(DAY);
  has(await say(eve, ".heist"), /BANK HEIST/);
  await say(eve, ".heist cancel");
  assert.deepStrictEqual(await db.raw().get(C.WORLD, "bankHeists"), {});
});

test("shared names: .flip still mirrors images, .join still takes invite links", async () => {
  has(await say(eve, ".flip h"), /reply to an image with \*\.mirror/);
  const link = "https://chat.whatsapp.com/ABCDEFGHIJKLMNOP";
  has(await say(eve, `.join ${link}`), /Owner only/);
  let code = null;
  sock.groupAcceptInvite = async (c) => { code = c; return GROUP; };
  const before = outbox.length;
  await handleMessageUpsert(sock, {
    type: "notify",
    messages: [{ key: { remoteJid: GROUP, id: "OWNER1", fromMe: true, participant: sock.user.id }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: `.join ${link}` } }],
  });
  has(outbox.slice(before).map((m) => m.text).join(), /Joined \*Test\*/);
  assert.strictEqual(code, "ABCDEFGHIJKLMNOP");
});

test("the leaderboard, .bal and .networth agree with each other", async () => {
  await patch(cat, (u) => { Object.assign(u, { wallet: 194_736, bank: 0, inv: { ferrari: 1 }, props: [], stocks: {}, bonds: [], loan: null, interest: 0 }); });
  has(await say(cat, ".bal"), /Total: \*₲194,736\*\n💎 Net worth: ₲434,736/); // a Ferrari counts for 40%
  has(await say(cat, ".networth"), /Items\s*: ₲240,000.*Total: ₲434,736/s);
  has(await say(cat, ".top"), /Net worth: money plus everything they own.*cat\* — ₲434,736/s);
});

test("world commands and every leaderboard", async () => {
  for (const c of ["networth", "economyweather", "news", "npc", "vibe", "p", "bal {bob}", "wanted", "crimehistory", "legacy", "relationship", "economy", "search bo"]) {
    const out = await say(ann, `.${c}`);
    assert.ok(out.length > 10 && !/failed:|undefined|NaN|\[object/.test(out), `.${c} → ${out}`);
  }
  for (const b of ["", "group", "weekly", "bank", "level", "business", "couples", "teams", "families"]) {
    const out = await say(ann, `.top ${b}`);
    assert.ok(!/failed:|undefined|NaN/.test(out), `.top ${b} → ${out}`);
  }
  has(await say(ann, ".top group", { chat: LID_GROUP }), /bob/);
});

test("retire: child heir, reset, legacy bonus", async () => {
  await patch(ann, (u) => { u.wallet = 4_000_000; u.beneficiary = null; });
  has(await say(ann, ".beneficiary Zed"), /will inherit/);
  has(await say(ann, ".retire"), /Zed — that's who you'll play as/);
  has(await say(ann, ".retire confirm"), /You are now \*Zed\*/);
  const u = await acc(ann);
  assert.ok(u.wallet > 1_900_000 && u.uses <= 1 && u.legacy.gen === 2 && u.legacy.points > 60);
  assert.strictEqual((await couple(ann)).children.length, 0);
});

test("levels: one every 50 commands, announced, and old XP levels carry over", async () => {
  await patch(cat, (u) => { u.uses = 98; u.cd = {}; u.wallet = 1000; delete u.jail; });
  assert.ok(!/LEVEL UP/.test(await say(cat, ".bal"))); // 99
  assert.ok(!/LEVEL UP/.test(await say(cat, ".flip 5"))); // a refusal doesn't count
  assert.strictEqual((await acc(cat)).uses, 99);
  has(await say(cat, ".vibe"), /vibe today.*\n---\n🎉 \*LEVEL UP!\* @\d+ is now \*level 3\*!\n💰 Bonus: \*₲450\*\n🔓 Crime, heists.*Pizza Delivery\* — \*\.job delivery\*/s);
  assert.deepStrictEqual(outbox.at(-1).mentions, [cat.pn]);
  assert.deepStrictEqual([(await acc(cat)).uses, (await acc(cat)).wallet], [100, 1450]);
  has(await say(cat, ".p"), /Level 3 .* 0\/50 commands/);
  has(await say(cat, ".top level"), /cat\* — level 3 _\(1\/50\)_/);

  // Somebody from before: level 10 and halfway to 11 stays exactly that.
  for (const [xp, lvl, uses] of [[0, 1, 0], [49, 1, 49], [50, 2, 50], [199, 2, 99], [200, 3, 100], [4050, 10, 450], [4525, 10, 475], [4999, 10, 499]]) {
    assert.deepStrictEqual([core.level({ xp }), core.usesOf({ xp })], [lvl, uses], `${xp} XP`);
  }
  await patch(cat, (u) => { delete u.uses; u.xp = 4525; });
  has(await say(cat, ".p"), /Level 10 .* 25\/50/);
  assert.deepStrictEqual([(await acc(cat)).uses, (await acc(cat)).xp], [476, undefined]);
});

test("a command that fails halfway changes nothing", async () => {
  await patch(ann, (u) => { u.wallet = 10; });
  const before = JSON.stringify([await acc(ann), await acc(bob)].map((u) => ({ ...u, interestAt: 0, stormAt: 0, seen: 0, interest: 0 })));
  await say(ann, ".trip paris");
  await say(ann, ".marry");
  const after = JSON.stringify([await acc(ann), await acc(bob)].map((u) => ({ ...u, interestAt: 0, stormAt: 0, seen: 0, interest: 0 })));
  assert.strictEqual(after, before);
});

test("divorce splits the account; optout leaves no trace and blocks rejoining", async () => {
  has(await say(ann, ".divorce confirm"), /divorced/);
  assert.strictEqual((await acc(bob)).coupleId, null);
  has(await say(dan, ".optout"), /permanently deletes/);
  has(await say(dan, ".optout confirm"), /account is gone/);
  assert.strictEqual(await acc(dan), null);
  has(await say(dan, ".register dan"), /rejoin in/);
  skip(3 * DAY);
  has(await say(dan, ".register dan"), /Welcome/);
});

test("ecoadmin is owner-only", async () => {
  has(await say(eve, ".ecoadmin give {eve} 1m"), /Owner only/);
});

// More rounds for a deeper soak: FUZZ=20000 npm run test:economy
const ROUNDS = Number(process.env.FUZZ) || 3000;
test(`fuzz: ${ROUNDS} random rounds keep the books straight`, async () => {
  const names = registry.list().filter((c) => c.category === "Economy").flatMap((c) => [c.name, ...c.aliases]);
  const { PROPERTIES, STOCKS, BUSINESSES, PROJECTS, TRIPS, JOBS } = require("../src/economy/data");
  const words = [
    "{ann}", "{bob}", "{cat}", "{dan}", "{eve}", "ann", "bob", "all", "half", "0", "1", "2", "3", "50", "1000", "5k", "1m", "-5", "1e9",
    "confirm", "accept", "decline", "joint", "for", "use", "sell", "cancel", "clear", "limit", "buy", "redeem", "repair", "leader", "guilty", "innocent",
    "constructor", "__proto__", "toString", "🦊", "bio", "emoji", "Zed", "Kim", "x3", "#1",
    ...Object.keys(ITEMS), ...Object.keys(PROPERTIES), ...Object.keys(STOCKS), ...Object.keys(BUSINESSES), ...Object.keys(PROJECTS), ...Object.keys(TRIPS), ...Object.keys(JOBS),
    "create", "fund", "collect", "upgrade", "hire", "fire", "payroll", "close", "quit", "invite", "build", "promote", "demote", "kick", "leave", "settings", "open", "on", "withdraw", "officers",
  ];
  const pick = (l) => l[Math.floor(realRandom() * l.length)];
  // Mostly plausible commands, so the fuzz gets deep instead of bouncing off usage text.
  const recipes = [
    () => `date ${pick(["{ann}", "{bob}", "{cat}", "{dan}", "{eve}"])}`, () => "accept", () => "accept", () => "accept", () => "confirm", () => "confirm",
    () => pick(["engage", "propose", "marry", "havechild", "adopt", "love", "kiss", "makelove", "approve", "deny", "jointwithdraw 9k", "jointdeposit half", "buyprop shack joint", "sellprop joint 1", "divorce confirm"]),
    () => `${pick(["steal", "mug", "blackmail", "court", "give", "jointpay"])} ${pick(["{ann}", "{bob}", "{cat}", "{dan}", "{eve}"])} ${pick(["100", "5k", "all"])}`,
    () => `verdict ${pick(["guilty", "innocent"])}`, () => `business ${pick(["create cafe Beans", "create lemonade Z", "hire", "hire {bob}", "hire {cat}", "fund half", "payroll", "upgrade", "collect", "fire 1", "close confirm", "quit"])}`,
    () => `teamup ${pick(["create Alpha", "create Beta", "invite {ann}", "invite {bob}", "invite {eve}", "accept", "fund half", "build clubhouse", "withdraw 5k", "promote {bob}", "promote {bob} leader", "kick {eve}", "leave", "leave confirm", "settings open on", "accept Alpha"])}`,
    () => `auction ${pick(Object.keys(ITEMS))}`, () => `auction ${pick(Object.keys(ITEMS))} ${pick(["", "500"])}`,
    () => `trade ${pick(["{ann}", "{bob}", "{cat}"])} ${pick(["100", "rose", "2 coffee"])} for ${pick(["50", "ring", "nothing"])}`, () => "trade accept",
    () => `buystock ${pick(Object.keys(STOCKS))} ${pick(["1", "50", "max"])}`, () => `sellstock ${pick(Object.keys(STOCKS))} ${pick(["1", "all"])}`,
    () => pick(["loan 5k", "repay all", "deposit all", "withdraw all", "daily", "weekly", "work", "work", `job ${1 + Math.floor(realRandom() * 15)}`, "fish", "hunt", "mine", "npc", "interest", "buydaily 1", "buydaily ring", "buyblack 1 2", "treasury buy 5k", "treasury redeem", "register", "buyprop shack", "sellprop 1", "insure 1"]),
    () => `${pick(["flip", "bj", "bj"])} ${pick(["10", "500", "5k", "all", "half"])}`, () => pick(["hit", "stand", "double"]), () => pick(["hit", "stand"]),
    () => `rob ${pick(["{ann}", "{bob}", "{cat}", "{dan}", "{eve}"])}`, () => "join", () => "join", () => pick(["rob go", "rob go", "rob leave", "rob cancel", "rob"]),
    () => pick(["heist", "heist", "heist go", "heist leave", "heist cancel", "bail", "bail {bob}", "bail {eve}", "supplies"]),
    () => `buy ${pick(["sedan", "van", "ferrari", "scooter", "pistol", "rifle", "grenade 2", "drill", "thermite 2", "blueprints", "villa", "yacht joint"])}`,
    () => (realRandom() < 0.1 ? pick(["retire confirm", "optout confirm"]) : "bal"),
  ];

  // Random commands alone almost never line up into a wedding or a trial, so
  // whole sequences between random pairs are mixed in. Steps are free to fail.
  const nameOf = (p) => ["ann", "bob", "cat", "dan", "eve"][people.indexOf(p)];
  const stories = [
    (a, b, x) => [[a, `date {${x}}`], [b, "accept"], [a, "makelove"], [b, "accept"], [a, "engage"], [b, "accept"]],
    () => [["a", "propose"], ["b", "accept"], ["a", "marry"], ["b", "accept"], ["a", "buyprop shack"], ["a", "havechild"], ["b", "accept"]],
    () => [["a", "jointdeposit half"], ["a", "jointwithdraw 9k"], ["b", "approve"], ["b", "buyprop shack joint"], ["a", "approve"], ["a", "jointsettings limit 9k"], ["b", pick(["approve", "deny"])], ["a", "sellprop joint 1"], ["b", "approve"]],
    (a, b, x) => [[a, `${pick(["steal", "mug", "blackmail"])} {${x}}`], [a, "confirm"], [b, `court {${nameOf(a)}}`], [pick(people), "verdict guilty"], [pick(people), "verdict innocent"]],
    (a, b, x) => [[a, "business create lemonade Z"], [a, `business hire {${x}}`], [b, "accept"], [a, "business fund half"], [a, "business payroll"]],
    (a, b, x) => [[a, `teamup create T${Math.floor(realRandom() * 999)}`], [a, `teamup invite {${x}}`], [b, "teamup accept"], [a, "teamup fund half"], [a, `teamup promote {${x}}`], [a, "teamup build clubhouse"], [a, `teamup kick {${x}}`]],
    (a, b, x) => [[a, `trade {${x}} 100 for 50`], [b, "trade accept"]],
    (a, b, x) => [[a, `rob {${x}}`], ...people.map((p) => [p, "join"]), pick([[a, "rob go"], [a, "items sell sedan"], [b, "optout confirm"], [a, "retire confirm"], [a, "bal"]])],
    (a) => [[a, "heist"], ...people.map((p) => [p, "join"]), [a, "buy drill"], pick([[a, "heist go"], [a, "heist go"], [a, "optout confirm"], [a, "bal"]]), [a, "bail"]],
    (a) => [[a, "bj 500"], [a, pick(["hit", "double"])], [a, "hit"], [a, "stand"], [a, "flip half"]],
  ];
  async function story() {
    let [a, b] = [pick(people), pick(people)];
    const c = Object.values(await db.raw().all(C.COUPLES))[0];
    if (c && realRandom() < 0.5) {
      const find = async (id) => { for (const p of people) if ((await acc(p))?.id === id) return p; };
      [a, b] = [await find(c.a), await find(c.b)];
    }
    if (a === b) return;
    for (const p of [a, b]) if (await acc(p)) await patch(p, (u) => {
      u.inv.ring = 1; u.inv.dirt = 1; u.wallet += 80_000; u.bank += 10_000; u.created = 0; u.uses = Math.max(u.uses, 150);
      u.inv.sedan = 1;
      delete u.cd.robbed;
      delete u.jail;
      for (const k of ["rob", "robplan", "heist", "heistplan", "bj", "flip", "steal", "mug", "blackmail", ...Object.keys(u.cd).filter((k) => k.startsWith("crime:"))]) delete u.cd[k];
      delete u.effects.guard;
    });
    for (const [who, text] of pick(stories)(a, b, nameOf(b))) await step({ a, b }[who] || who, text);
  }

  const step = async (who, text) => {
    const out = await say(who, `.${text}`, { chat: pick([GROUP, GROUP, LID_GROUP]) });
    assert.ok(!/\* failed:|undefined|\bNaN\b|Infinity|\[object/.test(out), `.${text}\n→ ${out}`);
  };

  for (let i = 0; i < ROUNDS; i++) {
    const who = pick(people);
    if (i % 40 === 0) for (const p of people) if (await acc(p)) await patch(p, (u) => {
      u.wallet += 60_000;
      u.uses += 20;
      const item = pick(Object.keys(ITEMS));
      u.inv[item] = (u.inv[item] || 0) + 2;
    });
    if (i % 25 === 0) for (const c of Object.values(await db.raw().all(C.COUPLES))) await db.raw().set(C.COUPLES, c.id, { ...c, love: 90 });
    if (!(await acc(who))) await say(who, `.register ${who.name.toLowerCase()}`);
    if (realRandom() < 0.12) await story();
    else await step(who, realRandom() < 0.6 ? pick(recipes)() : `${pick(names)} ${Array.from({ length: Math.floor(realRandom() * 4) }, () => pick(words)).join(" ")}`);
    if (realRandom() < 0.4) skip(realRandom() * 3 * HOUR);
    if (i % 20 === 0) await checkBooks();
  }
  await checkBooks();
});

(async () => {
  registry.load();
  await db.init();
  if (S.REDIS_URL) {
    assert.strictEqual(db.raw().label, "Redis", "TEST_REDIS_URL is unreachable");
    if (db.raw().cache.size) {
      log("❌ That Redis already holds a bot's data. Use an empty one.");
      process.exit(1);
    }
  }
  await db.set("mode", "public");
  await db.set("ownerNumber", "15550000000");
  store.botStartTimestamp = Date.now();
  store.isConnected = true;
  store.sock = sock;
  metaCache.ttl = 0;

  let failed = 0;
  log("\n── Economy ───────────────────────────────────");
  const errors = [];
  const realError = console.error;
  console.log = () => {};
  console.error = (...a) => errors.push(a);
  if (S.REDIS_URL) test("everything in memory was saved to Redis", async () => {
    const before = structuredClone(Object.fromEntries(db.raw().cache));
    await db.raw().close();
    await db.init();
    const saved = Object.fromEntries(db.raw().cache);
    for (const [name, data] of Object.entries(before)) assert.deepStrictEqual(saved[name] || {}, JSON.parse(JSON.stringify(data)), name);
  });
  for (const [name, fn] of tests) {
    errors.length = 0;
    try {
      await fn();
      await checkBooks();
      assert.strictEqual(errors.length, 0, `logged errors: ${errors.map((e) => e.map((x) => x?.stack || x).join(" ")).join("\n")}`);
      log(`  ✅ ${name}`);
    } catch (err) {
      failed += 1;
      log(`  ❌ ${name}\n${String(err.stack || err).split("\n").slice(0, 30).map((l) => `     ${l}`).join("\n")}`);
    }
  }
  console.error = realError;
  console.log = log;
  log(failed ? `\n❌ ${failed} failed\n` : "\n✅ All economy tests passed\n");
  await db.raw().close();
  fs.rmSync(S.DATA_DIR, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})();
