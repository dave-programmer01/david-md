const core = require("./core");
const world = require("./world");
const { MIN, DAY, PROPERTIES, BUSINESSES } = require("./data");

const { C, fail } = core;

// ── Couples ──────────────────────────────────────────────────────────────
const STAGES = {
  dating: { label: "Dating", emoji: "🌱" },
  couple: { label: "Official couple", emoji: "💑" },
  engaged: { label: "Engaged", emoji: "💍" },
  married: { label: "Married", emoji: "💒" },
};

/** The wait between dates, love, trips and children — the same for all of them. */
const COUPLE_CD = 5 * MIN;

const partnerId = (c, u) => (c.a === u.id ? c.b : c.a);
const jointOpen = (c) => !!c && (c.stage === "engaged" || c.stage === "married");

/** A player's relationship, brought up to date (love decay, storms, expiry). */
async function couple(E, u = E.me) {
  const c = await E.tx.get(C.COUPLES, u.coupleId);
  if (!c) {
    u.coupleId = null;
    return null;
  }
  // Neglect costs a point a day once a couple has gone quiet for three days.
  const idle = Math.floor((E.now - c.touched) / DAY) - 3;
  if (idle > c.decayed) {
    c.love = Math.max(0, c.love - (idle - c.decayed));
    c.decayed = idle;
  }
  const hits = world.applyStorms(c, E.now);
  if (u.id === E.me.id) E.notes.push(...hits.map((h) => h.replace("your", "your joint")));
  if (c.pending && c.pending.at + DAY < E.now) c.pending = null;
  return c;
}

const partnerOf = (E, c, u = E.me) => E.tx.get(C.USERS, partnerId(c, u));

async function needCouple(E, stages = null) {
  const c = await couple(E);
  if (!c) core.fail(`💔 You're single! Ask someone out with *${E.p}date @user*`);
  if (stages && !stages.includes(c.stage)) {
    core.fail(`❌ You two are *${STAGES[c.stage].label.toLowerCase()}* — for this you need to be *${stages.map((s) => STAGES[s].label.toLowerCase()).join("* or *")}*.`);
  }
  const partner = await partnerOf(E, c);
  if (!partner) core.fail("❌ Your partner's account no longer exists.");
  return { c, partner };
}

function addLove(E, c, amount) {
  const gained = Math.max(1, Math.round(amount * (1 + core.vibe(E.me, "love", E.now))));
  const before = c.love;
  c.love = Math.min(100, c.love + gained);
  c.touched = E.now;
  c.decayed = 0;
  return c.love - before;
}

const loveBar = (c) => `${core.bar(c.love, 100)} ${c.love}/100`;

function jointLog(c, amount, note) {
  c.ledger.unshift({ t: Date.now(), a: Math.round(amount), n: note });
  if (c.ledger.length > 20) c.ledger.length = 20;
}

/** End a relationship: sell what's shared, split the money, keep the kids on record. */
async function dissolve(E, c) {
  const a = await E.tx.get(C.USERS, c.a);
  const b = await E.tx.get(C.USERS, c.b);
  let pot = c.joint + c.props.reduce((sum, p) => sum + Math.floor(world.propertyValue(p, E.now) * 0.9), 0);
  const fee = c.stage === "married" ? Math.floor(pot * 0.1) : 0;
  pot -= fee;
  if (fee) await core.toTreasury(E.tx, fee);
  const share = Math.floor(pot / 2);
  for (const u of [a, b]) {
    if (!u) continue;
    core.give(u, share, "Split of the joint account", { earned: false });
    u.children.push(...c.children.map((k) => ({ ...k })));
    u.coupleId = null;
  }
  E.tx.del(C.COUPLES, c.id);
  return { share, fee };
}

// ── Children & homes ─────────────────────────────────────────────────────
const childrenOf = (u, c) => [...(c?.children || []), ...u.children];
const hasHome = (u, c) => u.props.length > 0 || (c?.props.length || 0) > 0;

// ── Teams ────────────────────────────────────────────────────────────────
const team = (E, u = E.me) => E.tx.get(C.TEAMS, u.teamId);
const perks = async (E, u = E.me) => world.teamPerks(await team(E, u), E.now);

function teamLog(t, amount, note) {
  t.ledger.unshift({ t: Date.now(), a: Math.round(amount), n: note });
  if (t.ledger.length > 20) t.ledger.length = 20;
}

/** Remove a player from their team, handing over or disbanding as needed. */
async function leaveTeam(E, u) {
  const t = await team(E, u);
  u.teamId = null;
  if (!t) return null;
  t.members = t.members.filter((id) => id !== u.id);
  t.officers = t.officers.filter((id) => id !== u.id);
  if (!t.members.length) {
    const refund = core.give(u, t.bank, `${t.name} disbanded`, { earned: false });
    E.tx.del(C.TEAMS, t.id);
    return { team: t, disbanded: true, refund };
  }
  let heir = null;
  if (t.leader === u.id) {
    t.leader = t.officers[0] || t.members[0];
    t.officers = t.officers.filter((id) => id !== t.leader);
    heir = await E.tx.get(C.USERS, t.leader);
  }
  return { team: t, heir };
}

// ── Business ─────────────────────────────────────────────────────────────
const bizLabel = (biz) => `*#${biz.id}* ${BUSINESSES[biz.kind].emoji} *${biz.name}*`;

/** The player's business with this id. Without an id, the only one they have. */
function ownBusiness(E, id, usage) {
  const all = core.businessesOf(E.me);
  if (!all.length) fail(`❌ You don't own a business. See what you could start: *${E.p}business kinds*`);
  const biz = id === null ? all.length === 1 && all[0] : all.find((b) => b.id === id);
  if (biz) return biz;
  return fail(
    `${id === null ? "🏢 Which business?" : `❌ You don't have a business with id ${id}.`}\n\n${all.map(bizLabel).join("\n")}\n\n` +
    `Put its id in the command: *${E.p}${usage}*`
  );
}

/** Wind up a business. Real staff get their last wages first; returns what's left. */
async function closeBusiness(E, u, biz) {
  let left = Math.round(biz.invested * 0.4) + biz.treasury;
  for (const s of biz.staff) {
    const worker = s.userId && (await E.tx.get(C.USERS, s.userId));
    if (!worker) continue;
    const wages = Math.min(left, world.wageOwed(biz, s, E.now));
    core.give(worker, wages, `Final wages from ${biz.name}`);
    left -= wages;
    worker.employer = null;
  }
  u.businesses = u.businesses.filter((b) => b.id !== biz.id);
  return left;
}

/** Wind up everything a player owns, for when their account ends or starts over. */
async function closeAll(E, u) {
  for (const biz of core.businessesOf(u)) await closeBusiness(E, u, biz);
}

/** The business a player works at and who owns it, or null. */
async function workplace(E, u) {
  const boss = await E.tx.get(C.USERS, u.employer);
  const biz = boss && core.businessesOf(boss).find((b) => b.staff.some((s) => s.userId === u.id));
  return biz ? { boss, biz } : null;
}

async function quitJob(E, u) {
  const job = await workplace(E, u);
  u.employer = null;
  if (job) job.biz.staff = job.biz.staff.filter((s) => s.userId !== u.id);
  return job;
}

const propLabel = (p) => `${PROPERTIES[p.type].emoji} ${PROPERTIES[p.type].name}`;

module.exports = {
  COUPLE_CD,
  STAGES, partnerId, jointOpen, couple, partnerOf, needCouple, addLove, loveBar, jointLog, dissolve,
  childrenOf, hasHome, team, perks, teamLog, leaveTeam, propLabel,
  bizLabel, ownBusiness, closeBusiness, closeAll, workplace, quitJob,
};
