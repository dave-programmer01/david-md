const core = require("./core");
const crime = require("./crime");
const { MIN, HOUR, ITEMS } = require("./data");

const { C, money } = core;

/**
 * Heists: one player plans it, others pile into the car, and it goes off a
 * couple of minutes later. The plan is stored rather than held in memory, so a
 * restart in the middle delays a heist instead of losing it.
 */
const LOBBY_MS = 2 * MIN;
const COOLDOWN = 3 * HOUR;   // between heists, for everyone in the crew
const RECOVERY = 12 * HOUR;  // before the same player can be hit by another crew
const MIN_CREW = 2;
const FLOOR = 2_000;         // less than this between wallet and bank isn't worth a car
const CAP_EACH = 100_000;
const FROM_WALLET = [0.25, 0.45];
const FROM_BANK = [0.05, 0.12];
const FINE = 0.1;
const MIN_FINE = 500;
const HEAT = [2, 3];         // got away, got caught

const BASE = 0.3;
const PER_MEMBER = 0.05;
const MAX_FIREPOWER = 0.25;

const ON_FOOT = { name: "On foot", emoji: "👟", seats: 2, speed: -0.05 };
const rideOf = (id) => ITEMS[id] || ON_FOOT;

const owned = (u, kind) => Object.keys(u.inv).filter((id) => ITEMS[id]?.kind === kind);

/** The cars someone owns, roomiest first, then fastest. */
const carsOf = (u) =>
  owned(u, "vehicle").sort((a, b) => ITEMS[b].seats - ITEMS[a].seats || ITEMS[b].speed - ITEMS[a].speed);

/** The strongest weapon someone would bring, or null. */
const weaponOf = (u, { reusable = false } = {}) =>
  owned(u, "weapon").filter((id) => !reusable || !ITEMS[id].once).sort((a, b) => ITEMS[b].power - ITEMS[a].power)[0] || null;

/** crew[0] is whoever planned it. */
function odds(crew, target, vehicle, now) {
  const firepower = crew.reduce((sum, u) => sum + (ITEMS[weaponOf(u)]?.power || 0), 0);
  const defence = ITEMS[weaponOf(target, { reusable: true })]?.power || 0;
  const p =
    BASE + PER_MEMBER * (crew.length - 1) + Math.min(MAX_FIREPOWER, firepower) + rideOf(vehicle).speed +
    core.vibe(crew[0], "crime", now) - crew[0].crime.heat * 0.05 - defence;
  return Math.min(0.85, Math.max(0.05, p));
}

const all = async (tx) => (await tx.get(C.WORLD, "heists")) || tx.set(C.WORLD, "heists", {});
const at = async (tx, chat) => core.own(await all(tx), chat) || null;

async function crewOf(tx, h) {
  const crew = [];
  for (const id of h.crew) {
    const u = await tx.get(C.USERS, id);
    if (u) crew.push(u);
  }
  return crew;
}

const between = ([min, max]) => min + Math.random() * (max - min);

/**
 * Carry a heist out and remove it. Returns the announcement.
 *
 * Everything is judged by what people have at this moment, not when they signed
 * up: a car sold or a bodyguard hired in the meantime counts.
 */
async function launch(tx, h, now) {
  delete (await all(tx))[h.chat];

  const mentions = [];
  const tag = (u) => {
    if (!mentions.includes(u.jid)) mentions.push(u.jid);
    return `@${core.numberOf(u.jid)}`;
  };
  const off = (why) => ({ text: `🚫 *The heist is off.* ${why}`, mentions });

  const target = await tx.get(C.USERS, h.target);
  const crew = await crewOf(tx, h);
  if (!target || crew[0]?.id !== h.leader) return off("Somebody has left the economy.");
  const leader = crew[0];
  if (crew.length < MIN_CREW) return off(`Nobody got in with ${tag(leader)}, and it's not a one-person job.`);
  if (h.vehicle && !core.has(leader, h.vehicle)) return off(`${tag(leader)} no longer has the ${rideOf(h.vehicle).name}.`);
  const shield = crime.shielded(target, now);
  if (shield) return off(shield);
  if (target.wallet + target.bank < FLOOR) return off(`${tag(target)} has nothing worth taking.`);

  const p = odds(crew, target, h.vehicle, now);
  const ride = rideOf(h.vehicle);
  const won = core.chance(p);
  target.cd.robbed = now;

  const weapons = new Map();
  for (const u of crew) {
    u.cd.rob = now;
    crime.markTarget(u, target, now);
    u.crime.attempts += 1;
    crime.addHeat(u, HEAT[won ? 0 : 1], core.takeItem(u, "burner"), now);
    // A grenade is spent either way. Anything else is only lost to the police.
    const weapon = weaponOf(u);
    if (weapon && (!won || ITEMS[weapon].once)) core.takeItem(u, weapon);
    if (weapon) weapons.set(u.id, weapon);
  }
  const names = crew.map(tag).join(", ");

  if (won) {
    const haul = target.wallet * between(FROM_WALLET) + target.bank * between(FROM_BANK);
    const share = Math.max(1, Math.floor(Math.min(haul / crew.length, CAP_EACH)));
    const loot = core.seize(target, share * crew.length, "Lost in a heist");
    target.crime.lost += loot;
    crime.record(target, `${leader.username}'s crew of ${crew.length} took ${money(loot)} (heist)`);
    for (const u of crew) {
      core.give(u, share, `Share of the heist on ${target.username}`, { earned: false });
      u.crime.success += 1;
      u.crime.stolen += share;
      target.crime.claims[u.id] = { kind: "armed robbery", amount: share, at: now };
      crime.record(u, `Got ${money(share)} from the heist on ${target.username}`);
      core.gainXp({}, u, 25);
    }
    if (loot >= 20_000) await core.news(tx, `🚨 ${leader.username}'s crew robbed ${target.username} of ${money(loot)}.`);
    return {
      text:
        `${ride.emoji}💨 *They got away with it!*\n\n${names} hit ${tag(target)} for *${money(loot)}*.\n` +
        `Each of the ${crew.length} takes *${money(share)}* and ${crime.stars(HEAT[0])}\n\n` +
        `_${target.username}: you have 24 hours to take each of them to court._`,
      mentions,
    };
  }

  let fines = 0;
  for (const u of crew) {
    const paid = core.seize(u, crime.fineFor(u, FINE, MIN_FINE), `Fine for the heist on ${target.username}`);
    fines += paid;
    u.crime.caught += 1;
    u.crime.fines += paid;
    crime.record(u, `Caught in the heist on ${target.username}, fined ${money(paid)}`);
  }
  core.give(target, Math.floor(fines / 2), "Compensation for a failed heist", { earned: false });
  await core.toTreasury(tx, fines / 2);
  crime.record(target, `${leader.username}'s crew was caught trying to rob you`);
  const lost = [...weapons.values()].map((id) => core.itemLabel(id));
  return {
    text:
      `🚓 *Busted!* The police were waiting for ${names} outside ${tag(target)}'s place.\n\n` +
      `Fines: *${money(fines)}* in total — half goes to ${tag(target)}. Everyone gains ${crime.stars(HEAT[1])}` +
      (lost.length ? `\nLost: ${lost.join(", ")}` : ""),
    mentions,
  };
}

/** Carry out every heist whose time has come. */
async function settle(tx, now) {
  for (const h of Object.values((await tx.get(C.WORLD, "heists")) || {})) {
    if (h.goesAt > now) continue;
    const { text, mentions } = await launch(tx, h, now);
    tx.after(() => core.notify(h.chat, text, mentions));
  }
}

module.exports = {
  LOBBY_MS, COOLDOWN, RECOVERY, MIN_CREW, FLOOR, ON_FOOT,
  rideOf, carsOf, weaponOf, odds, all, at, crewOf, launch, settle,
};
