const core = require("./core");
const crime = require("./crime");
const crews = require("./crews");
const { MIN, DAY, ITEMS } = require("./data");

const { money } = core;

/**
 * The big one: a group takes on the bank's vault. Nobody's own coins are at
 * stake — the crew either splits the vault or goes to jail together.
 */
const VAULT = 500_000;       // split evenly between everyone in the crew
const LOBBY_MS = 3 * MIN;    // long enough to go shopping
const COOLDOWN = DAY;        // for everyone who took part
const MIN_CREW = 2;

// Two people with empty pockets get a coin toss, so a small or broke group can
// still play. Everything else only ever adds to that.
const BASE = 0.5;
const PER_EXTRA = 0.03;      // for each person beyond the first two
const MAX_EXTRA = 0.12;
const PER_GUN = 0.01;
const MAX_GUNS = 0.05;
const GETAWAY = 0.03;
const MAX_ODDS = 0.9;

const SUPPLIES = Object.keys(ITEMS).filter((id) => ITEMS[id].kind === "supply");
const ownsKind = (u, kind) => Object.keys(u.inv).some((id) => ITEMS[id]?.kind === kind);

/**
 * What a crew brings between them, and their chances. One of each supply is all
 * a job needs, so `supplies` names whoever's gets used.
 */
function prepare(crew) {
  const supplies = {};
  for (const id of SUPPLIES) supplies[id] = crew.find((u) => core.has(u, id)) || null;
  const armed = crew.filter((u) => ownsKind(u, "weapon")).length;
  const car = crew.some((u) => ownsKind(u, "vehicle"));
  const odds = Math.min(MAX_ODDS,
    BASE + Math.min(MAX_EXTRA, PER_EXTRA * Math.max(0, crew.length - MIN_CREW)) + Math.min(MAX_GUNS, PER_GUN * armed) + (car ? GETAWAY : 0) +
    SUPPLIES.reduce((sum, id) => sum + (supplies[id] ? ITEMS[id].boost : 0), 0));
  return { supplies, armed, car, odds };
}

/** Carry a heist out and remove it. Returns the announcement. */
async function launch(tx, h, now) {
  delete (await crews.all(tx, "heist"))[h.chat];

  const { mentions, tag } = crews.tagger();
  const crew = await crews.members(tx, h);
  const off = (why) => ({ text: `🚫 *The heist is off.* ${why}`, mentions });
  if (crew[0]?.id !== h.leader) return off("Whoever planned it has left the economy.");
  if (crew.length < MIN_CREW) return off(`Nobody joined ${tag(crew[0])}, and nobody robs a bank alone.`);

  const { supplies, odds } = prepare(crew);
  const won = core.chance(odds);
  const used = SUPPLIES.filter((id) => supplies[id]);
  for (const id of used) core.takeItem(supplies[id], id);

  const share = Math.floor(VAULT / crew.length);
  for (const u of crew) {
    u.cd.heist = now;
    u.crime.attempts += 1;
    if (won) {
      core.give(u, share, "Share of the bank heist", { earned: false });
      u.crime.success += 1;
      u.crime.stolen += share;
      crime.record(u, `Robbed the bank and got away with ${money(share)}`);
      core.gainXp({}, u, 50);
    } else {
      u.jail = now + crime.JAIL_MS;
      u.crime.caught += 1;
      crime.record(u, "Went to jail for trying to rob the bank");
    }
  }

  const names = crew.map(tag).join(", ");
  const spent = used.length ? `\n_Used up: ${used.map((id) => core.itemLabel(id)).join(", ")}_` : "";
  if (won) {
    await core.news(tx, `🏦 ${crew[0].username}'s crew of ${crew.length} emptied the bank vault: ${money(VAULT)} gone!`);
    return {
      text: `🏦💰 *THE VAULT IS EMPTY!*\n\n${names} walked out with *${money(VAULT)}* — that's *${money(share)}* each!${spent}`,
      mentions,
    };
  }
  await core.news(tx, `🚔 ${crew[0].username}'s crew was caught robbing the bank.`);
  return {
    text:
      `🚔 *BUSTED!* The alarm went off, and ${names} are going to jail.\n\n` +
      `Serve *${core.dur(crime.JAIL_MS)}*, or pay *${money(crime.BAIL)}* bail to walk out now.\n` +
      `_No work, gambling or crime from behind bars._${spent}`,
    mentions,
  };
}

const settle = (tx, now) => crews.settle(tx, "heist", launch, now);

module.exports = { VAULT, LOBBY_MS, COOLDOWN, MIN_CREW, SUPPLIES, prepare, launch, settle };
