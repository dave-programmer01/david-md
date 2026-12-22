const define = require("../../economy/define");
const core = require("../../economy/core");
const world = require("../../economy/world");
const social = require("../../economy/social");
const { MIN, DAY, JOBS, BEG_DONORS, GATHER, ITEMS } = require("../../economy/data");

const { money, rand, chance, pick, fail } = core;

const WORK_CD = 2 * MIN;
const GATHER_CD = 5 * MIN; // fish, hunt and mine, each on its own clock
const COFFEE = 0.25;

const payText = (job) => `${money(job.pay[0])}–${money(job.pay[1])}`;

/** ".job 3", ".job chef", ".job dog walker" -> a job id, or null. */
function findJob(text) {
  const ids = Object.keys(JOBS);
  if (/^#?\d+$/.test(text)) return ids[Number(text.replace("#", "")) - 1] || null;
  const compact = text.toLowerCase().replace(/[^a-z]/g, "");
  if (!compact) return null;
  const nameOf = (id) => JOBS[id].name.toLowerCase().replace(/[^a-z]/g, "");
  const exact = ids.find((id) => id === compact || nameOf(id) === compact);
  if (exact) return exact;
  const partial = ids.filter((id) => nameOf(id).includes(compact));
  return partial.length === 1 ? partial[0] : null;
}

function jobList(E) {
  const lvl = core.level(E.me);
  const mine = core.own(JOBS, E.me.job);
  const lines = Object.entries(JOBS).map(([id, job], i) =>
    `*${i + 1}.* ${job.emoji} *${job.name}* — ${payText(job)}` +
    (id === E.me.job ? " ✅" : lvl < job.level ? ` · 🔒 level ${job.level}` : ""));
  return (
    `💼 *Jobs*\n${mine ? `You're a *${mine.name}*.` : "You don't have a job yet."} You're level *${lvl}*.\n\n${lines.join("\n")}\n\n` +
    `Pick one with *${E.p}job <number or name>*, then *${E.p}work* every ${core.dur(WORK_CD)}.\n_Pay is per shift, before bonuses. You can switch any time._`
  );
}

/** One fish/hunt/mine command, built from its table in the catalogue. */
function gather(kind, emoji) {
  const g = GATHER[kind];
  return define({
    name: kind,
    desc: `${g.verb.replace("went ", "Go ").replace(/^G/, "G")} for coins and rare finds`,
    usage: `.${kind}`,
    run: async (E) => {
      const { me } = E;
      core.cooldown(me, kind, GATHER_CD, "You need a breather");
      const tooled = core.has(me, g.tool);
      const weather = world.weatherAt(E.now);
      const perks = await social.perks(E);
      const found = core.weighted(g.table);
      const mult =
        (1 + (tooled ? 0.5 : 0) + perks.gather + core.vibe(me, "gather", E.now)) *
        core.legacyMult(me) * (kind === "mine" ? weather.mining || 1 : 1);
      const got = core.earn(E, me, rand(found.min, found.max) * mult, `${kind[0].toUpperCase()}${kind.slice(1)}ing`);

      const lines = [`${emoji} You ${g.verb} and found ${found.name} ${found.emoji}`, `*+${money(got)}*`];
      if (kind === "mine" && weather.mining) lines.push("🪙 _Gold Rush: double pay!_");
      if (chance(tooled ? 0.06 : 0.03)) {
        const rare = pick(g.rare);
        core.addItem(me, rare);
        lines.push(`\n✨ *Rare find!* ${core.itemLabel(rare)} — worth about ${money(ITEMS[rare].price)}.\n_Sell it with ${E.p}auction, or keep it._`);
      } else if (!tooled) {
        lines.push(`_A ${ITEMS[g.tool].name} would earn you 50% more — watch the ${E.p}dailyshop._`);
      }
      core.quest(E, me, kind);
      core.gainXp(E, me, 10);
      return lines.join("\n");
    },
  });
}

module.exports = [
  define({
    name: "daily",
    desc: "Claim your daily coins, streak bonus and rent",
    usage: ".daily",
    run: async (E) => {
      const { me, now } = E;
      const last = me.cd.daily || 0;
      core.cooldown(me, "daily", DAY, "You've already claimed today");
      me.streak = last && now - last <= 2 * DAY ? me.streak + 1 : 1;

      const c = await social.couple(E);
      const kids = Math.min(8, social.childrenOf(me, c).length);
      const perks = await social.perks(E);
      const clover = !!me.effects.clover;
      delete me.effects.clover;

      const base = 500 + Math.min(me.streak - 1, 7) * 75 + core.level(me) * 25;
      const amount = base * (1 + kids * 0.05 + perks.daily + core.vibe(me, "daily", now)) * core.legacyMult(me) * (clover ? 2 : 1);
      const got = core.give(me, amount, "Daily reward");

      const lines = [`🎁 *Daily claimed!* +${money(got)}`, `🔥 Streak: *${me.streak}* day${me.streak === 1 ? "" : "s"}`];
      if (clover) lines.push("🍀 Your lucky clover doubled it!");
      if (kids) lines.push(`👶 Family bonus: +${kids * 5}%`);

      const rent = world.collectRent(me.props, now);
      if (rent) lines.push(`🏠 Rent collected: +${money(core.give(me, rent, "Rent"))}`);
      if (c?.props.length) {
        const joint = world.collectRent(c.props, now);
        if (joint) {
          c.joint += joint;
          social.jointLog(c, joint, "Rent");
          lines.push(`🏡 Joint rent: +${money(joint)} to your joint account`);
        }
      }
      core.gainXp(E, me, 40);
      return lines.join("\n");
    },
  }),

  define({
    name: "weekly",
    desc: "Claim a bigger reward once a week",
    usage: ".weekly",
    run: async (E) => {
      const { me } = E;
      core.cooldown(me, "weekly", 7 * DAY, "You've already claimed this week");
      const got = core.give(me, (4000 + core.level(me) * 150) * core.legacyMult(me), "Weekly reward");
      core.gainXp(E, me, 150);
      return `🎊 *Weekly reward!* +${money(got)}\nBack in 7 days for more.`;
    },
  }),

  define({
    name: "job",
    aliases: ["jobs"],
    desc: "See the jobs you can do and pick one",
    usage: ".job  |  .job <number or name>",
    run: async (E) => {
      const { me } = E;
      const text = E.args.join(" ").trim();
      if (!text) return jobList(E);
      const id = findJob(text);
      if (!id) fail(`❌ There's no job called "${text}". See the list with *${E.p}job*`);
      const job = JOBS[id];
      if (core.level(me) < job.level) fail(`🔒 ${job.emoji} *${job.name}* needs level *${job.level}*, and you're level ${core.level(me)}.`);
      if (me.job === id) return `${job.emoji} You're already a *${job.name}*. Get to *${E.p}work*!`;
      me.job = id;
      return `${job.emoji} You're now a *${job.name}*, earning *${payText(job)}* a shift.\nStart with *${E.p}work*`;
    },
  }),

  define({
    name: "work",
    desc: "Do a shift at the job you picked with .job",
    usage: ".work",
    run: async (E) => {
      const { me } = E;
      const job = core.own(JOBS, me.job);
      if (!job) return jobList(E);
      if (core.level(me) < job.level) fail(`🔒 You need level *${job.level}* to work as a *${job.name}*. Pick another job: *${E.p}job*`);
      core.cooldown(me, "work", WORK_CD, "You're still tired from your last shift");
      const weather = world.weatherAt(E.now);
      const perks = await social.perks(E);
      const mult =
        weather.income * core.legacyMult(me) * (me.crime.heat >= 5 ? 0.75 : 1) *
        (1 + (core.has(me, "laptop") ? 0.25 : 0) + (me.effects.coffee > E.now ? COFFEE : 0) + perks.work + core.vibe(me, "work", E.now));
      const got = core.earn(E, me, rand(...job.pay) * mult, `Work: ${job.name}`);
      core.quest(E, me, "work");
      core.gainXp(E, me, 5);
      return (
        `${job.emoji} *${job.name}* — you ${pick(job.did)} and earned *${money(got)}*.` +
        (weather.income !== 1 ? `\n${weather.emoji} _${weather.name}: ${core.pct(weather.income - 1)} pay_` : "") +
        (me.crime.heat >= 5 ? "\n🚨 _Five wanted stars — nobody pays you full rate._" : "")
      );
    },
  }),

  define({
    name: "beg",
    desc: "Ask strangers for spare change",
    usage: ".beg",
    run: async (E) => {
      const { me } = E;
      core.cooldown(me, "beg", 3 * MIN, "People are starting to recognise you");
      core.quest(E, me, "beg");
      core.gainXp(E, me, 3);
      if (chance(0.3)) return `🙅 ${pick(BEG_DONORS)} looked at you and walked away.`;
      const got = core.earn(E, me, rand(20, 150), "Begging");
      return `🥺 ${pick(BEG_DONORS)} gave you *${money(got)}*.`;
    },
  }),

  gather("fish", "🎣"),
  gather("hunt", "🏹"),
  gather("mine", "⛏️"),

  define({
    name: "quests",
    aliases: ["quest"],
    desc: "Today's three quests",
    usage: ".quests",
    run: async (E) => {
      const q = core.questsFor(E.me, E.now);
      const lines = q.list.map((x) =>
        `${x.done ? "✅" : "▫️"} *${core.questText(x)}* — ${money(x.reward)}\n     ${core.bar(x.have, x.n)} ${Math.min(x.have, x.n)}/${x.n}`);
      return (
        `📜 *Today's quests*\n\n${lines.join("\n")}\n\n` +
        (q.bonus ? "🏅 All done — bonus collected!" : `Finish all three for a *${money(1500)}* bonus.`) +
        `\n_Rewards pay out by themselves. New quests in ${core.dur(world.untilNext(E.now, DAY))}._`
      );
    },
  }),
];
