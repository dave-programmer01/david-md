const core = require("./core");
const { MIN, HOUR, DAY, CRIME_LEVEL: MIN_LEVEL } = require("./data");

const { fail } = core;

/**
 * Rules every crime shares, whether it's one pickpocket or a car full of them.
 * All of this is a game between registered players over play money.
 */
const SAME_TARGET = 6 * HOUR;

// Jail is where a failed bank heist ends. `user.jail` is when they get out.
const JAIL_MS = 15 * MIN;
const BAIL = 5_000;
const jailed = (u, now) => (u.jail || 0) > now;
/** Commands that need you to be a free person. Money and social ones still work. */
const OUTSIDE = new Set([
  "work", "beg", "fish", "hunt", "mine", "flip", "blackjack", "sporty",
  "steal", "mug", "blackmail", "confirm", "rob", "heist", "join", "buyblack",
]);

const stars = (heat) => (heat ? "⭐".repeat(heat) : "none");

function record(u, text) {
  u.crime.history.unshift({ t: Date.now(), text });
  if (u.crime.history.length > 20) u.crime.history.length = 20;
}

/** Why a player is off limits to everyone right now, or null. */
function shielded(user, now) {
  if (core.level(user) < MIN_LEVEL || now - user.created < DAY) return `🛡️ ${user.username} is new here and still protected.`;
  if ((user.effects.guard || 0) > now) return `🕴️ ${user.username} has a bodyguard. You think better of it.`;
  return null;
}

/** Everything that rules out this person robbing that one. */
function checkTarget(E, user) {
  const { me, now } = E;
  if (me.coupleId && me.coupleId === user.coupleId) fail("💔 Your own partner?! Absolutely not.");
  if (core.level(me) < MIN_LEVEL) fail(`🐣 You need to be *level ${MIN_LEVEL}* for a life of (pretend) crime.`);
  const shield = shielded(user, now);
  if (shield) fail(shield);
  const again = (me.cd[`crime:${user.id}`] || 0) + SAME_TARGET - now;
  if (again > 0) fail(`👀 ${user.username} is watching for you. Wait *${core.dur(again)}* or pick someone else.`);
}

/** Start the clock on robbing the same person again, and forget the old ones. */
function markTarget(u, user, now) {
  for (const [key, at] of Object.entries(u.cd)) if (key.startsWith("crime:") && now - at > SAME_TARGET) delete u.cd[key];
  u.cd[`crime:${user.id}`] = now;
}

/** Add wanted stars. A burner phone, used up by its owner's crime, halves them. */
function addHeat(u, stars, burner, now) {
  u.crime.heat = Math.min(5, u.crime.heat + (burner ? Math.floor(stars / 2) : stars));
  u.crime.heatAt = now;
}

const fineFor = (u, share, min) => Math.max(min, Math.min(20_000, Math.round((u.wallet + u.bank) * share)));

module.exports = {
  MIN_LEVEL, SAME_TARGET, JAIL_MS, BAIL, OUTSIDE, jailed,
  stars, record, shielded, checkTarget, markTarget, addHeat, fineFor,
};
