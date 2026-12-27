const db = require("../db");
const store = require("../store");
const { numberOf, findParticipant, identitiesOf } = require("../lib/ctx");
const { CURRENCY, MIN, HOUR, DAY, ITEMS, QUESTS, VIBES, JOBS, COMMANDS_PER_LEVEL, UNLOCKS } = require("./data");

// Collections in the same KV store as everything else (files or Postgres).
const C = {
  USERS: "eco_users",     // accountId -> account
  IDS: "eco_ids",         // any WhatsApp JID (phone or LID) -> accountId
  NAMES: "eco_names",     // lowercase username -> accountId
  TEAMS: "eco_teams",     // teamId -> team
  COUPLES: "eco_couples", // coupleId -> couple
  WORLD: "eco_world",     // state | news | auctions | trials | robberies | bankHeists | sporty | left
};

/** A player-facing refusal. Aborts the transaction, so nothing half-applies. */
class EcoError extends Error {
  constructor(message, mentions = []) {
    super(message);
    this.mentions = mentions;
  }
}
const fail = (message, mentions) => { throw new EcoError(message, mentions); };

// ── Locking ──────────────────────────────────────────────────────────────
// Every economy command is a read-modify-write over shared balances. Running
// them one at a time means a double-tapped .withdraw or two robbers hitting the
// same wallet can never both spend the same coins. Each command is a few
// in-memory reads, so serialising them costs nothing noticeable.
let tail = Promise.resolve();
function exclusive(fn) {
  const run = tail.then(fn, fn);
  tail = run.then(() => {}, () => {});
  return run;
}

/**
 * A unit of work. Records are cloned on first read and written back only on
 * commit, and only if they changed — so a command that fails halfway leaves
 * every balance exactly as it was.
 */
class Tx {
  constructor() {
    this.rows = new Map();
    this.afters = [];
  }

  async get(col, id) {
    if (id === null || id === undefined || id === "") return null;
    const key = `${col}\u0000${id}`;
    const row = this.rows.get(key);
    if (row) return row.value;
    const stored = await db.raw().get(col, id, null);
    const value = stored === null || stored === undefined ? null : structuredClone(stored);
    if (col === C.USERS && value) moveBusiness(value);
    this.rows.set(key, { col, id, value, snap: value === null ? null : JSON.stringify(stored) });
    return value;
  }

  set(col, id, value) {
    const key = `${col}\u0000${id}`;
    const row = this.rows.get(key);
    if (row) row.value = value;
    else this.rows.set(key, { col, id, value, snap: undefined });
    return value;
  }

  del(col, id) {
    const key = `${col}\u0000${id}`;
    const row = this.rows.get(key);
    if (row) row.value = null;
    else this.rows.set(key, { col, id, value: null, snap: "?" });
  }

  /** Every record in a collection, for rankings. READ-ONLY: mutate via get(). */
  async scan(col) {
    const all = await db.raw().all(col);
    for (const row of this.rows.values()) {
      if (row.col !== col) continue;
      if (row.value === null) delete all[row.id];
      else all[row.id] = row.value;
    }
    return all;
  }

  /** Side effects (messages to other chats) that must only happen on commit. */
  after(fn) {
    this.afters.push(fn);
  }

  async commit() {
    for (const row of this.rows.values()) {
      if (row.value === null) {
        if (row.snap !== null) await db.raw().del(row.col, row.id);
        continue;
      }
      if (JSON.stringify(row.value) !== row.snap) await db.raw().set(row.col, row.id, row.value);
    }
  }
}

async function runAfters(tx) {
  for (const fn of tx.afters) {
    try {
      await fn();
    } catch (err) {
      console.error("Economy notification failed:", err.message);
    }
  }
}

/** Send outside a command reply — auction results, verdicts. */
async function notify(chat, text, mentions = []) {
  if (!store.sock || !chat) return;
  await store.sock.sendMessage(chat, { text, mentions });
}

// ── Formatting & parsing ─────────────────────────────────────────────────
const money = (n) => `${CURRENCY}${Math.round(n || 0).toLocaleString("en-US")}`;
const price = (n) => `${CURRENCY}${Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (n, digits = 0) => `${n >= 0 ? "+" : "−"}${Math.abs(n * 100).toFixed(digits)}%`;

function dur(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const parts = [["d", Math.floor(s / 86400)], ["h", Math.floor((s % 86400) / 3600)], ["m", Math.floor((s % 3600) / 60)], ["s", s % 60]]
    .filter(([, v]) => v > 0)
    .slice(0, 2);
  return parts.length ? parts.map(([u, v]) => `${v}${u}`).join(" ") : "0s";
}

const ago = (t) => (Date.now() - t < 45_000 ? "just now" : `${dur(Date.now() - t).split(" ")[0]} ago`);

/** "500", "1,500", "10k", "2.5m", "all", "half" -> integer, or null. */
function parseAmount(token, max = Infinity) {
  if (token === undefined || token === null) return null;
  const t = String(token).toLowerCase().replace(/[,_₲$]/g, "");
  if (t === "all" || t === "max") return Math.max(0, Math.floor(max));
  if (t === "half") return Math.max(0, Math.floor(max / 2));
  const m = t.match(/^(\d+(?:\.\d+)?)([kmb])?$/);
  if (!m) return null;
  const n = Math.floor(parseFloat(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9 }[m[2]] || 1));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** "2" or "#2" -> 2, anything else -> null. */
const parseId = (word) => (/^#?\d+$/.test(word || "") ? Number(word.replace("#", "")) : null);

/** Parse an amount the player must supply, with friendly failures. */
function needAmount(token, max, usage, what = "that") {
  const n = parseAmount(token, max);
  if (n === null) fail(`How much? e.g. *${usage}*\n_You can also use 10k, 2.5m, half or all._`);
  if (n <= 0) fail(`❌ You don't have anything to ${what}.`);
  if (n > max) fail(`❌ That's more than you have — the most you can ${what} is *${money(max)}*.`);
  return n;
}

const bar = (value, max, size = 10) => {
  const filled = Math.max(0, Math.min(size, Math.round((value / max) * size)));
  return "▰".repeat(filled) + "▱".repeat(size - filled);
};

const spark = (values) => {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const blocks = "▁▂▃▄▅▆▇█";
  return values.map((v) => blocks[max === min ? 3 : Math.round(((v - min) / (max - min)) * 7)]).join("");
};

// ── Randomness ───────────────────────────────────────────────────────────
const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const chance = (p) => Math.random() < p;
const pick = (list) => list[Math.floor(Math.random() * list.length)];

/** Seeded generator, for things that must agree for everyone all day. */
function seeded(seed) {
  let h = 2166136261;
  for (const ch of String(seed)) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function weighted(list, r = Math.random()) {
  const total = list.reduce((sum, x) => sum + x.weight, 0);
  let roll = r * total;
  for (const x of list) {
    roll -= x.weight;
    if (roll < 0) return x;
  }
  return list[list.length - 1];
}

/** Look up a key someone typed, without "constructor" finding Object's own. */
const own = (obj, key) => (Object.hasOwn(obj, key) ? obj[key] : undefined);

const dayOf = (now = Date.now()) => Math.floor(now / DAY);
const weekKey = (now = Date.now()) => Math.floor((dayOf(now) + 3) / 7); // weeks roll over on Monday, UTC

// ── Accounts ─────────────────────────────────────────────────────────────
const newId = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function newUser(id, username, jid, name) {
  const now = Date.now();
  return {
    id, username, jid, ids: [], name: name || username, bio: "", emoji: "👤",
    created: now, seen: now, renamed: 0,
    wallet: 500, bank: 0, interest: 0, interestAt: now,
    uses: 0, credit: 600, loan: null, loansRepaid: 0, loansLate: 0,
    cd: {}, streak: 0, inv: {}, effects: {},
    ledger: [], stats: { earned: 0, spent: 0 }, week: { key: weekKey(now), earned: 0 },
    stocks: {}, bonds: [], props: [], stormAt: now,
    job: null, businesses: [], bizSeq: 0, employer: null, coupleId: null, teamId: null,
    children: [], beneficiary: null, legacy: { points: 0, gen: 1, ancestors: [] },
    crime: { heat: 0, heatAt: now, attempts: 0, success: 0, caught: 0, stolen: 0, lost: 0, fines: 0, won: 0, lostCases: 0, claims: {}, history: [] },
    quests: null,
  };
}

// Accounts from when a player could own just one business keep it in `business`.
// It becomes number 1 of their `businesses` the next time the account is used.
/** Everything a player owns and runs. Works on accounts from scan() too. */
const businessesOf = (u) => u.businesses || (u.business ? [{ id: 1, ...u.business }] : []);
function moveBusiness(u) {
  if (u.businesses) return;
  u.businesses = businessesOf(u);
  u.bizSeq = u.businesses.length;
  delete u.business;
}

// Every COMMANDS_PER_LEVEL commands is a level; `uses` counts them. Accounts from
// when levels came from XP have no `uses` yet, and start from the level (and the
// share of the next one) that their XP had earned.
function usesOf(u) {
  if (Number.isFinite(u.uses)) return u.uses;
  const exact = Math.sqrt((u.xp || 0) / 50);
  const whole = Math.floor(exact);
  const part = ((u.xp || 0) - 50 * whole ** 2) / (50 * (2 * whole + 1));
  return whole * COMMANDS_PER_LEVEL + Math.floor(part * COMMANDS_PER_LEVEL);
}
const level = (u) => Math.floor(usesOf(u) / COMMANDS_PER_LEVEL) + 1;
/** How far into the current level someone is, in commands. */
const levelProgress = (u) => usesOf(u) % COMMANDS_PER_LEVEL;
function setLevel(u, n) {
  u.uses = (n - 1) * COMMANDS_PER_LEVEL;
  delete u.xp;
}
const legacyMult = (u) => 1 + (u.legacy?.points || 0) / 100;

/** The account behind this message, learning any new identity it arrives with. */
async function self(tx, ctx) {
  const ids = ctx.senderIds?.length ? ctx.senderIds : [ctx.sender];
  let accountId = null;
  for (const jid of ids) {
    accountId = await tx.get(C.IDS, jid);
    if (accountId) break;
  }
  const user = await tx.get(C.USERS, accountId);
  if (!user) return null;

  for (const jid of ids) {
    if (!user.ids.includes(jid)) {
      user.ids.push(jid);
      tx.set(C.IDS, jid, user.id);
    }
  }
  user.jid = ctx.sender;
  if (ctx.m?.pushName) user.name = ctx.m.pushName;
  if (Date.now() - user.seen > MIN) user.seen = Date.now();
  return user;
}

async function byJid(tx, ctx, jid) {
  const ids = new Set([jid]);
  // A mention may use the phone JID while the account was made from the LID
  // (or the reverse). The group's member list knows both.
  const member = findParticipant(ctx.participants, [jid]);
  if (member) identitiesOf(member).forEach((x) => ids.add(x));
  for (const id of ids) {
    const user = await tx.get(C.USERS, await tx.get(C.IDS, id));
    if (user) return user;
  }
  return null;
}

const byName = async (tx, name) => tx.get(C.USERS, await tx.get(C.NAMES, String(name).toLowerCase()));

/** The people a message points at: everyone mentioned, and whoever it replies to. */
function pointedAt(ctx) {
  const q = ctx.quoted;
  // Replying to one of the bot's own messages is a conversation with the bot,
  // not a target — and the bot's number is usually the owner's account.
  const replied = q?.sender && !store.ownMessages.has(q.key?.id) ? [q.sender] : [];
  return [...(ctx.mentions || []), ...replied];
}

/**
 * Who a command is aimed at: a mention, a replied-to message, @username, or
 * (when `bare` is set) a plain username as the first word. Returns the account
 * and the arguments left over, so amounts are never mistaken for people.
 */
async function target(E, { args = E.ctx.args, bare = true } = {}) {
  const { ctx, tx } = E;
  const rest = args.filter((a) => !a.startsWith("@"));

  for (const jid of pointedAt(ctx)) {
    const user = await byJid(tx, ctx, jid);
    if (user) return { user, rest };
    fail(`❌ @${numberOf(jid)} hasn't joined the economy yet.\nThey can join with *${E.p}register <username>*`, [jid]);
  }

  for (const a of args.filter((x) => x.startsWith("@"))) {
    const user = await byName(tx, a.slice(1));
    if (user) return { user, rest };
  }

  if (bare && rest.length && parseAmount(rest[0], 1) === null) {
    const user = await byName(tx, rest[0]);
    if (user) return { user, rest: rest.slice(1) };
  }
  return null;
}

async function needTarget(E, usage, opts) {
  const found = await target(E, opts);
  if (!found) fail(`Who? Mention them, reply to them, or use their username:\n*${usage}*`);
  return found;
}

/** Same as needTarget, but yourself is not an answer. */
async function needOther(E, usage, opts) {
  const found = await needTarget(E, usage, opts);
  if (found.user.id === E.me.id) fail("❌ That's you. Pick someone else.");
  return found;
}

// ── Money movement ───────────────────────────────────────────────────────
function log(u, amount, note) {
  u.ledger.unshift({ t: Date.now(), a: Math.round(amount), n: note });
  if (u.ledger.length > 30) u.ledger.length = 30;
}

function rollWeek(u, now = Date.now()) {
  const key = weekKey(now);
  if (u.week?.key !== key) u.week = { key, earned: 0 };
}

/** Add coins to a wallet. `earned: false` for money that isn't income (transfers, withdrawals). */
function give(u, amount, note, { earned = true } = {}) {
  amount = Math.floor(amount);
  if (amount <= 0) return 0;
  u.wallet += amount;
  if (earned) {
    u.stats.earned += amount;
    rollWeek(u);
    u.week.earned += amount;
  }
  log(u, amount, note);
  return amount;
}

/** Take coins from a wallet, or fail with how short they are. */
function take(u, amount, note, { spent = true } = {}) {
  amount = Math.ceil(amount);
  if (u.wallet < amount) {
    const short = amount - u.wallet;
    fail(
      `❌ You need *${money(amount)}* in your wallet — you're *${money(short)}* short.` +
        (u.bank >= short ? `\nYou have enough in the bank: *.withdraw ${short}*` : "")
    );
  }
  u.wallet -= amount;
  if (spent) u.stats.spent += amount;
  log(u, -amount, note);
  return amount;
}

/** Take as much of `amount` as they have, wallet first then bank. Returns what was taken. */
function seize(u, amount, note) {
  amount = Math.max(0, Math.floor(amount));
  const fromWallet = Math.min(u.wallet, amount);
  const fromBank = Math.min(u.bank, amount - fromWallet);
  u.wallet -= fromWallet;
  u.bank -= fromBank;
  const total = fromWallet + fromBank;
  if (total) log(u, -total, note);
  return total;
}

async function toTreasury(tx, amount) {
  const state = await tx.get(C.WORLD, "state");
  if (state) state.treasury = (state.treasury || 0) + Math.max(0, Math.floor(amount));
}

async function news(tx, text) {
  const list = (await tx.get(C.WORLD, "news")) || [];
  list.unshift({ t: Date.now(), text });
  if (list.length > 25) list.length = 25;
  tx.set(C.WORLD, "news", list);
}

// ── Inventory ────────────────────────────────────────────────────────────
const has = (u, item) => (u.inv[item] || 0) > 0;
function addItem(u, item, qty = 1) {
  u.inv[item] = (u.inv[item] || 0) + qty;
}
function takeItem(u, item, qty = 1) {
  if ((u.inv[item] || 0) < qty) return false;
  u.inv[item] -= qty;
  if (u.inv[item] <= 0) delete u.inv[item];
  return true;
}

/** Find an item by id or name, loosely: "ring", "Engagement Ring", "fishing". */
function findItem(text) {
  const t = String(text || "").toLowerCase().trim();
  if (!t) return null;
  if (Object.hasOwn(ITEMS, t)) return t;
  const compact = t.replace(/[^a-z0-9]/g, "");
  const entries = Object.entries(ITEMS);
  const exact = entries.find(([id, i]) => i.name.toLowerCase() === t || i.name.toLowerCase().replace(/[^a-z0-9]/g, "") === compact || id === compact);
  if (exact) return exact[0];
  const partial = entries.filter(([, i]) => i.name.toLowerCase().includes(t));
  return partial.length === 1 ? partial[0][0] : null;
}

const itemLabel = (id, qty = 1) => `${ITEMS[id].emoji} ${ITEMS[id].name}${qty > 1 ? ` ×${qty}` : ""}`;

// ── Cooldowns, levels, quests, vibes ─────────────────────────────────────────
function cooldown(u, key, ms, message) {
  const left = (u.cd[key] || 0) + ms - Date.now();
  if (left > 0) fail(`⏳ ${message || "Not yet"} — try again in *${dur(left)}*.`);
  u.cd[key] = Date.now();
}

/** Count a command toward the next level. Returns the announcement if that was the one. */
function countCommand(u, p) {
  const before = level(u);
  u.uses = usesOf(u) + 1;
  delete u.xp;
  const now = level(u);
  if (now === before) return null;
  const bonus = give(u, now * 150, `Level ${now} bonus`);
  return [
    `🎉 *LEVEL UP!* @${numberOf(u.jid)} is now *level ${now}*!`,
    `💰 Bonus: *${money(bonus)}*`,
    ...(UNLOCKS[now] ? [`🔓 ${UNLOCKS[now]}`] : []),
    ...Object.entries(JOBS).filter(([, job]) => job.level === now).map(([id, job]) => `🔓 New job: ${job.emoji} *${job.name}* — *${p}job ${id}*`),
    `_Next level in ${COMMANDS_PER_LEVEL} commands._`,
  ].join("\n");
}

function questsFor(u, now = Date.now()) {
  const day = dayOf(now);
  if (u.quests?.day === day) return u.quests;
  const rnd = seeded(`${u.id}:quests:${day}`);
  const pool = [...QUESTS];
  const list = [];
  while (list.length < 3 && pool.length) {
    const q = pool.splice(Math.floor(rnd() * pool.length), 1)[0];
    let n = q.n[0] + Math.floor(rnd() * (q.n[1] - q.n[0] + 1));
    if (q.money) n = Math.round(n / 500) * 500;
    list.push({ id: q.id, n, have: 0, reward: q.reward[0] + Math.floor(rnd() * (q.reward[1] - q.reward[0] + 1)), done: false });
  }
  u.quests = { day, list, bonus: false };
  return u.quests;
}

const questText = (q) => {
  const def = QUESTS.find((d) => d.id === q.id);
  const text = def.text.replace("{n}", def.money ? money(q.n) : q.n);
  return q.n === 1 ? text.replace(" times", " time").replace("(s)", "") : text.replace("(s)", "s");
};

/** Count progress toward today's quests; pays out the moment one completes. */
function quest(E, u, id, amount = 1) {
  const quests = questsFor(u, E.now);
  for (const q of quests.list) {
    if (q.id !== id || q.done) continue;
    q.have = Math.min(q.n, q.have + amount);
    if (q.have < q.n) continue;
    q.done = true;
    give(u, q.reward, "Quest reward");
    E.notes.push(`📜 Quest complete — *${questText(q)}*! +${money(q.reward)}`);
  }
  if (!quests.bonus && quests.list.every((q) => q.done)) {
    quests.bonus = true;
    give(u, 1500, "All daily quests done");
    E.notes.push(`🏅 All of today's quests done! Bonus *${money(1500)}*`);
  }
}

/** Income from doing something, with quest progress for the player acting. */
function earn(E, u, amount, note) {
  const got = give(u, amount, note);
  if (u.id === E.me?.id && got) quest(E, u, "earn", got);
  return got;
}

const vibeOf = (u, now = Date.now()) => VIBES[Math.floor(seeded(`${u.id}:vibe:${dayOf(now)}`)() * VIBES.length)];
const vibe = (u, key, now) => vibeOf(u, now).effect[key] || 0;

module.exports = {
  C, EcoError, fail, exclusive, Tx, runAfters, notify,
  money, price, pct, dur, ago, parseAmount, needAmount, parseId, bar, spark,
  rand, chance, pick, own, seeded, weighted, dayOf, weekKey,
  newId, newUser, businessesOf, usesOf, level, levelProgress, setLevel, legacyMult,
  self, byJid, byName, pointedAt, target, needTarget, needOther,
  log, rollWeek, give, take, seize, toTreasury, news, earn,
  has, addItem, takeItem, findItem, itemLabel,
  cooldown, countCommand, questsFor, questText, quest, vibeOf, vibe,
  numberOf,
};
