const define = require("../../economy/define");
const core = require("../../economy/core");
const world = require("../../economy/world");
const social = require("../../economy/social");
const pending = require("../../economy/pending");
const { MIN, HOUR, DAY } = require("../../economy/data");

const { C, fail, money } = core;

// All of this is a game between registered players over play money.
const MIN_LEVEL = 3;
const SAME_TARGET = 6 * HOUR;
const COURT_FEE = 250;
const TRIAL_MS = 5 * MIN;

const CRIMES = {
  steal: { label: "theft", emoji: "🤏", cd: 30 * MIN, base: 0.45, item: "lockpick", from: "wallet", floor: 200, take: [0.1, 0.25], cap: 50_000, fine: 0.1, minFine: 300, heat: [1, 2] },
  mug: { label: "mugging", emoji: "🥊", cd: HOUR, base: 0.35, item: "mask", from: "wallet", floor: 500, take: [0.2, 0.4], cap: 100_000, fine: 0.15, minFine: 600, heat: [1, 3] },
  blackmail: { label: "blackmail", emoji: "🗂️", cd: 6 * HOUR, base: 0.4, needs: "dirt", from: "bank", floor: 5_000, take: [0.05, 0.1], cap: 75_000, fine: 0.2, minFine: 1_500, heat: [2, 3] },
};

const stars = (heat) => (heat ? "⭐".repeat(heat) : "none");

function record(u, text) {
  u.crime.history.unshift({ t: Date.now(), text });
  if (u.crime.history.length > 20) u.crime.history.length = 20;
}

const odds = (kind, me, now) =>
  Math.min(0.85, Math.max(0.05,
    CRIMES[kind].base + core.vibe(me, "crime", now) - me.crime.heat * 0.05 + (CRIMES[kind].item && core.has(me, CRIMES[kind].item) ? 0.2 : 0)));

/** Everything that rules a crime out, checked when planned and again on confirm. */
function checkAllowed(E, kind, user) {
  const { me, now } = E;
  const k = CRIMES[kind];
  if (me.coupleId && me.coupleId === user.coupleId) fail("💔 Your own partner?! Absolutely not.");
  if (core.level(me) < MIN_LEVEL) fail(`🐣 You need to be *level ${MIN_LEVEL}* for a life of (pretend) crime.`);
  const wait = (me.cd[kind] || 0) + k.cd - now;
  if (wait > 0) fail(`⏳ Lie low for *${core.dur(wait)}* first.`);
  if (core.level(user) < MIN_LEVEL || now - user.created < DAY) fail(`🛡️ ${user.username} is new here and still protected.`);
  if ((user.effects.guard || 0) > now) fail(`🕴️ ${user.username} has a bodyguard. You think better of it.`);
  const again = (me.cd[`crime:${user.id}`] || 0) + SAME_TARGET - now;
  if (again > 0) fail(`👀 ${user.username} is watching for you. Wait *${core.dur(again)}* or pick someone else.`);
  if (k.needs && !core.has(me, k.needs)) fail(`🗂️ You need a *Dirt File* for that. Try the *${E.p}blackmarket*.`);
  if (user[k.from] < k.floor) fail(`🪙 ${user.username} doesn't have enough ${k.from === "bank" ? "in the bank" : "on them"} to be worth it.`);
}

const fineFor = (k, u) => Math.max(k.minFine, Math.min(20_000, Math.round((u.wallet + u.bank) * k.fine)));

const plan = (kind, verb, desc) =>
  define({
    name: kind,
    desc,
    usage: `.${kind} @user`,
    run: async (E) => {
      const { user } = await core.needOther(E, `${E.p}${kind} @user`);
      checkAllowed(E, kind, user);
      const k = CRIMES[kind];
      pending.put("crime", E.me.id, { kind, target: user.id }, MIN);
      return (
        `${k.emoji} *Plan: ${verb} ${user.username}*\n\n` +
        `Chance of success: *${Math.round(odds(kind, E.me, E.now) * 100)}%*\n` +
        `If you're caught: a *${money(fineFor(k, E.me))}* fine and ${"⭐".repeat(k.heat[1])}\n\n` +
        `Go for it? *${E.p}confirm* _(60 seconds)_`
      );
    },
  });

module.exports = [
  plan("steal", "pick the pocket of", "Try to pickpocket another player (game only)"),
  plan("mug", "mug", "Riskier than stealing, with a bigger payoff (game only)"),
  plan("blackmail", "blackmail", "Squeeze a player's bank with a Dirt File (game only)"),

  define({
    name: "confirm",
    desc: "Go through with the crime you planned",
    usage: ".confirm",
    run: async (E) => {
      const { me, tx, now } = E;
      const crime = pending.peek("crime", me.id);
      if (!crime) fail(`🤷 You haven't planned anything. *${E.p}steal*, *${E.p}mug* or *${E.p}blackmail* someone first.`);
      pending.drop("crime", me.id);
      const user = await tx.get(C.USERS, crime.target);
      if (!user) fail("❌ They've left the economy.");
      checkAllowed(E, crime.kind, user);

      const k = CRIMES[crime.kind];
      const p = odds(crime.kind, me, now);
      for (const [key, at] of Object.entries(me.cd)) if (key.startsWith("crime:") && now - at > SAME_TARGET) delete me.cd[key];
      me.cd[crime.kind] = now;
      me.cd[`crime:${user.id}`] = now;
      me.crime.attempts += 1;
      if (k.item) core.takeItem(me, k.item);
      if (k.needs) core.takeItem(me, k.needs);
      const burner = core.takeItem(me, "burner");
      const addHeat = (n) => {
        me.crime.heat = Math.min(5, me.crime.heat + (burner ? Math.floor(n / 2) : n));
        me.crime.heatAt = now;
      };

      if (k.from === "wallet" && core.takeItem(user, "padlock")) {
        addHeat(1);
        record(me, `Tried ${k.label} on ${user.username}, foiled by a padlock`);
        record(user, `Your padlock stopped ${me.username}`);
        return `🔒 ${E.at(user)}'s padlock held! ${E.at(me)} legged it with nothing.\nWanted level: ${stars(me.crime.heat)}`;
      }

      if (core.chance(p)) {
        const share = k.take[0] + Math.random() * (k.take[1] - k.take[0]);
        const loot = Math.max(1, Math.min(k.cap, Math.floor(user[k.from] * share)));
        user[k.from] -= loot;
        core.log(user, -loot, `Lost to ${k.label}`);
        core.give(me, loot, `Proceeds of ${k.label}`, { earned: false });
        addHeat(k.heat[0]);
        me.crime.success += 1;
        me.crime.stolen += loot;
        user.crime.lost += loot;
        // The victim gets a day to take it to court, once.
        user.crime.claims[me.id] = { kind: k.label, amount: loot, at: now };
        record(me, `Got ${money(loot)} from ${user.username} (${k.label})`);
        record(user, `${me.username} took ${money(loot)} (${k.label})`);
        core.gainXp(E, me, 15);
        if (loot >= 20_000) await core.news(tx, `${k.emoji} ${me.username} got away with ${money(loot)} from ${user.username}.`);
        return (
          `${k.emoji} *It worked!* ${E.at(me)} got away with *${money(loot)}* from ${E.at(user)}.\nWanted level: ${stars(me.crime.heat)}\n\n` +
          `_${user.username}: you have 24 hours to take them to *${E.p}court*. A padlock or the bank keeps coins safe._`
        );
      }

      const paid = core.seize(me, fineFor(k, me), `Fine for ${k.label}`);
      core.give(user, Math.floor(paid / 2), `Compensation from ${me.username}`, { earned: false });
      await core.toTreasury(tx, paid / 2);
      addHeat(k.heat[1]);
      me.crime.caught += 1;
      me.crime.fines += paid;
      record(me, `Caught attempting ${k.label} on ${user.username}, fined ${money(paid)}`);
      record(user, `${me.username} was caught attempting ${k.label} on you`);
      return `🚨 *Busted!* ${E.at(me)} was caught red-handed trying it on ${E.at(user)}.\nFine: *${money(paid)}* — half goes to the victim.\nWanted level: ${stars(me.crime.heat)}`;
    },
  }),

  define({
    name: "court",
    aliases: ["sue"],
    desc: "Take someone who robbed you to court",
    usage: ".court @user",
    permission: "group",
    run: async (E) => {
      const { me, tx } = E;
      const trials = (await tx.get(C.WORLD, "trials")) || {};
      const open = Object.values(trials).find((t) => t.chat === E.ctx.chat);
      if (open) fail(`⚖️ The court is busy. The current case closes in *${core.dur(open.closes - E.now)}* — see *${E.p}verdict*`);

      const found = await core.target(E);
      if (!found) {
        const claims = [];
        for (const [id, claim] of Object.entries(me.crime.claims)) {
          const u = await tx.get(C.USERS, id);
          if (u) claims.push(`• *${E.p}court ${u.username}* — ${claim.kind}, ${money(claim.amount)}`);
        }
        return claims.length ? `⚖️ *You can sue:*\n${claims.join("\n")}` : "⚖️ Nobody has wronged you in the last 24 hours. (Lucky you.)";
      }
      const { user } = found;
      const claim = me.crime.claims[user.id];
      if (!claim) fail(`⚖️ You have no case against ${user.username} from the last 24 hours.`);
      core.take(me, COURT_FEE, "Court filing fee");
      await core.toTreasury(tx, COURT_FEE);
      delete me.crime.claims[user.id];

      const id = await world.nextId(tx);
      trials[id] = { id, chat: E.ctx.chat, plaintiff: me.id, defendant: user.id, kind: claim.kind, amount: claim.amount, votes: {}, closes: E.now + TRIAL_MS };
      tx.set(C.WORLD, "trials", trials);
      return (
        `⚖️ *Court is in session!*\n\n${E.at(me)} accuses ${E.at(user)} of *${claim.kind}* — *${money(claim.amount)}*.\n\n` +
        `Everyone else is the jury:\n*${E.p}verdict guilty*\n*${E.p}verdict innocent*\n\n` +
        `The ruling comes in *${core.dur(TRIAL_MS)}*. If guilty, the accused pays back 1.5× — *${money(claim.amount * 1.5)}*.`
      );
    },
  }),

  define({
    name: "verdict",
    aliases: ["vote"],
    desc: "Vote as a juror, or see the open case",
    usage: ".verdict guilty|innocent",
    permission: "group",
    run: async (E) => {
      const { me, tx } = E;
      const trials = (await tx.get(C.WORLD, "trials")) || {};
      const trial = Object.values(trials).find((t) => t.chat === E.ctx.chat);
      if (!trial) fail("⚖️ There's no case open in this group.");
      const plaintiff = await tx.get(C.USERS, trial.plaintiff);
      const defendant = await tx.get(C.USERS, trial.defendant);
      const count = (v) => Object.values(trial.votes).filter((x) => x === v).length;

      const say = (E.args[0] || "").toLowerCase();
      const vote = ["guilty", "g"].includes(say) ? "guilty" : ["innocent", "notguilty", "not", "i"].includes(say) ? "innocent" : null;
      if (!vote) {
        return (
          `⚖️ *${plaintiff?.username} v ${defendant?.username}*\n${trial.kind}, ${money(trial.amount)}\n\n` +
          `Guilty: *${count("guilty")}* · Innocent: *${count("innocent")}*\nRuling in *${core.dur(trial.closes - E.now)}*\n\n*${E.p}verdict guilty* or *${E.p}verdict innocent*`
        );
      }
      if (me.id === trial.plaintiff || me.id === trial.defendant) fail("⚖️ You're a party to this case — you can't be on the jury.");
      const changed = trial.votes[me.id];
      trial.votes[me.id] = vote;
      return `🗳️ ${E.at(me)} ${changed ? "changed their vote to" : "votes"} *${vote}*. (${count("guilty")}–${count("innocent")})\n_Ruling in ${core.dur(trial.closes - E.now)}._`;
    },
  }),

  define({
    name: "wanted",
    desc: "Your wanted level and the most-wanted list",
    usage: ".wanted",
    run: async (E) => {
      const { me } = E;
      const most = Object.values(await E.tx.scan(C.USERS))
        .map((u) => ({ u, heat: Math.max(0, u.crime.heat - Math.floor((E.now - u.crime.heatAt) / (6 * HOUR))) }))
        .filter((x) => x.heat > 0)
        .sort((a, b) => b.heat - a.heat || b.u.crime.stolen - a.u.crime.stolen)
        .slice(0, 5);
      return (
        `🚨 *Your wanted level:* ${stars(me.crime.heat)}\n` +
        (me.crime.heat ? `_Loses a star every 6 hours. Each star makes crime harder and court riskier._` : "_Squeaky clean._") +
        (most.length ? `\n\n*Most wanted*\n${most.map(({ u, heat }, i) => `${i + 1}. *${u.username}* ${stars(heat)}`).join("\n")}` : "")
      );
    },
  }),

  define({
    name: "crimeprofile",
    desc: "A player's (pretend) criminal record",
    usage: ".crimeprofile [@user]",
    run: async (E) => {
      const u = (await core.target(E))?.user || E.me;
      const c = u.crime;
      const rate = c.attempts ? Math.round((c.success / c.attempts) * 100) : 0;
      return (
        `🕵️ *${u.username}'s record*\n\nWanted     : ${stars(c.heat)}\nAttempts   : ${c.attempts} _(${rate}% success)_\n` +
        `Caught     : ${c.caught}\nStolen     : *${money(c.stolen)}*\nLost       : ${money(c.lost)}\nFines paid : ${money(c.fines)}\nIn court   : ${c.won} won, ${c.lostCases} lost`
      );
    },
  }),

  define({
    name: "crimehistory",
    desc: "Recent crimes you were part of",
    usage: ".crimehistory",
    run: async (E) => {
      const h = E.me.crime.history;
      return h.length ? `📂 *Case files*\n\n${h.slice(0, 10).map((x) => `• ${x.text} _${core.ago(x.t)}_`).join("\n")}` : "📂 Nothing on file.";
    },
  }),
];
