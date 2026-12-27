const define = require("../../economy/define");
const core = require("../../economy/core");
const world = require("../../economy/world");
const social = require("../../economy/social");
const sporty = require("../../economy/sporty");
const { childName } = require("../../economy/family");
const { DAY, RETIRE_LEVEL } = require("../../economy/data");

const { C, fail, money } = core;

const ADOPT_COST = 10_000;
const RETIRE_WORTH = 1_000_000;
const ESTATE_TAX = 0.1;
const INHERITANCE = 0.5;

const age = (k, now) => {
  // A real-life day is a year, so children actually grow up while you play.
  const years = Math.floor((now - k.born) / DAY);
  return years < 1 ? "newborn" : `${years} yr${years === 1 ? "" : "s"}`;
};

async function heirName(E, u) {
  const b = u.beneficiary;
  if (!b) return null;
  if (b.kind === "child") return `${b.name} (your child)`;
  return (await E.tx.get(C.USERS, b.id))?.username || null;
}

module.exports = [
  define({
    name: "family",
    desc: "Your family tree",
    usage: ".family [@user]",
    run: async (E) => {
      const found = await core.target(E);
      const u = found?.user || E.me;
      const c = await social.couple(E, u);
      const partner = c && (await social.partnerOf(E, c, u));
      const kids = social.childrenOf(u, c);
      const heir = await heirName(E, u);
      return (
        `👪 *The family of ${u.username}*\n_Generation ${u.legacy.gen}_\n\n` +
        (partner ? `${social.STAGES[c.stage].emoji} Partner: *${partner.username}* _(${social.STAGES[c.stage].label.toLowerCase()})_\n` : "💔 No partner\n") +
        (kids.length ? `\n👶 *Children*\n${kids.map((k) => `• ${k.name}${k.adopted ? " 🤝" : ""} — ${age(k, E.now)}`).join("\n")}\n_+${Math.min(8, kids.length) * 5}% on every ${E.p}daily_\n` : "👶 No children yet\n") +
        `\n📜 Beneficiary: ${heir ? `*${heir}*` : `not set (*${E.p}beneficiary*)`}`
      );
    },
  }),

  define({
    name: "adopt",
    desc: "Adopt a child, on your own or as a couple",
    usage: ".adopt [name]",
    run: async (E) => {
      const { me } = E;
      const c = await social.couple(E);
      const married = c?.stage === "married";
      if (!social.hasHome(me, married ? c : null)) fail(`🏠 You need a home before you can adopt. See *${E.p}properties*`);
      const kids = social.childrenOf(me, c);
      if (kids.length >= 8) fail("👶 Your house is full!");
      const name = childName(E.args.join(" "), kids);
      core.cooldown(me, "adopt", social.COUPLE_CD, "The agency is still processing your last adoption");
      core.take(me, ADOPT_COST, `Adopted ${name}`);
      (married ? c.children : me.children).push({ name, born: E.now, adopted: true });
      if (married) social.addLove(E, c, 6);
      await core.news(E.tx, `🤝 ${me.username} adopted *${name}*.`);
      return `🤝 *${name}* has a new home${married ? " with you both" : ""}! Your *${E.p}daily* rewards went up 5%.`;
    },
  }),

  define({
    name: "beneficiary",
    aliases: ["heir"],
    desc: "Choose who inherits when you retire",
    usage: ".beneficiary @user  |  .beneficiary <child's name>  |  .beneficiary clear",
    run: async (E) => {
      const { me } = E;
      const text = E.args.join(" ").trim();
      if (text.toLowerCase() === "clear") {
        me.beneficiary = null;
        return "✅ Beneficiary cleared.";
      }
      const kids = social.childrenOf(me, await social.couple(E));
      const kid = kids.find((k) => k.name.toLowerCase() === text.toLowerCase());
      if (kid) {
        me.beneficiary = { kind: "child", name: kid.name };
        return `📜 *${kid.name}* will inherit from you. When you *${E.p}retire*, you carry on as them and keep half your estate.`;
      }
      const found = await core.target(E);
      if (found) {
        if (found.user.id === me.id) fail("❌ You can't leave it to yourself. Nice try.");
        me.beneficiary = { kind: "user", id: found.user.id };
        return `📜 ${E.at(found.user)} will inherit half your estate when you retire.`;
      }
      const heir = await heirName(E, me);
      return (
        `📜 Beneficiary: ${heir ? `*${heir}*` : "not set"}\n\n*${E.p}beneficiary @user* — another player gets half your estate\n` +
        `*${E.p}beneficiary <child>* — you carry on as your child and keep half\n` +
        (kids.length ? `_Your children: ${kids.map((k) => k.name).join(", ")}_` : `_No children yet — ${E.p}havechild or ${E.p}adopt_`)
      );
    },
  }),

  define({
    name: "retire",
    desc: "Retire, start a new generation and earn a permanent bonus",
    usage: ".retire",
    run: async (E) => {
      const { me, tx } = E;
      const worth = Math.max(0, world.netWorth(me, await world.state(tx), null, E.now).total);
      const lvl = core.level(me);
      if (lvl < RETIRE_LEVEL && worth < RETIRE_WORTH) {
        fail(`👴 You can retire at *level ${RETIRE_LEVEL}* or a net worth of *${money(RETIRE_WORTH)}*.\nYou're at level ${lvl} with ${money(worth)}.`);
      }
      if (me.bj) fail(`🃏 Finish your blackjack hand first: *${E.p}hit* or *${E.p}stand*.`);
      if ((await sporty.betsOf(tx, me.id)).length) fail(`🎯 You have bets on matches that haven't been played yet. See how they end first: *${E.p}sporty*`);
      const wait = (me.cd.retire || 0) + 14 * DAY - E.now;
      if (wait > 0) fail(`⏳ You only just took over. You can retire again in *${core.dur(wait)}*.`);

      const c = await social.couple(E);
      const points = Math.floor(Math.sqrt(worth / 1000)) + lvl;
      const inheritance = Math.floor(worth * INHERITANCE);
      const heir = me.beneficiary?.kind === "user" ? await tx.get(C.USERS, me.beneficiary.id) : null;
      const kid = me.beneficiary?.kind === "child" ? social.childrenOf(me, c).find((k) => k.name === me.beneficiary.name) : null;

      if ((E.args[0] || "").toLowerCase() !== "confirm") {
        return (
          `👴 *Ready to retire?*\n\nYour estate: *${money(worth)}*\n` +
          `Legacy points: *+${points}* → permanent *+${me.legacy.points + points}%* on what you earn\n` +
          `Half the estate goes to: *${heir ? heir.username : kid ? `${kid.name} — that's who you'll play as` : "nobody — it's lost"}*\n\n` +
          `Your money, level, items, property and businesses reset. Your partner, team, name and crime record stay.\n` +
          (heir || kid ? "" : `\n⚠️ Set a *${E.p}beneficiary* first, or the money is gone.\n`) +
          `\nSure? *${E.p}retire confirm*`
        );
      }

      await core.toTreasury(tx, worth * ESTATE_TAX);
      await social.closeAll(E, me);
      const ancestor = { gen: me.legacy.gen, estate: worth, level: lvl, at: E.now, heir: heir?.username || kid?.name || null };

      const fresh = core.newUser(me.id, me.username, me.jid, me.name);
      for (const key of ["wallet", "bank", "interest", "uses", "loan", "streak", "inv", "effects", "stocks", "bonds", "props", "beneficiary", "quests", "job"]) me[key] = fresh[key];
      me.cd = { retire: E.now, daily: me.cd.daily || 0, weekly: me.cd.weekly || 0 };
      me.interestAt = E.now;
      me.stormAt = E.now;
      me.ledger = [];
      me.legacy.points += points;
      me.legacy.gen += 1;
      me.legacy.ancestors.unshift(ancestor);
      if (me.legacy.ancestors.length > 10) me.legacy.ancestors.length = 10;

      if (heir) core.give(heir, inheritance, `Inheritance from ${me.username}`, { earned: false });
      if (kid) {
        core.give(me, inheritance, "Inheritance", { earned: false });
        me.children = me.children.filter((k) => k !== kid);
        if (c) c.children = c.children.filter((k) => k !== kid);
      }
      await core.news(tx, `👴 ${me.username} retired with an estate of ${money(worth)}. Generation ${me.legacy.gen} begins.`);
      return (
        `👴 *Generation ${ancestor.gen} takes a bow.*\n\n` +
        (heir ? `${E.at(heir)} inherits *${money(inheritance)}*.\n` : kid ? `You are now *${kid.name}*, with an inheritance of *${money(inheritance)}*.\n` : "") +
        `You start generation *${me.legacy.gen}* with a permanent *+${me.legacy.points}%* earnings bonus.`
      );
    },
  }),

  define({
    name: "legacy",
    desc: "Your generations and permanent bonus",
    usage: ".legacy [@user]",
    run: async (E) => {
      const found = await core.target(E);
      const u = found?.user || E.me;
      const l = u.legacy;
      return (
        `🏛️ *The legacy of ${u.username}*\n\nGeneration: *${l.gen}*\nLegacy points: *${l.points}* → +${l.points}% earnings\n\n` +
        (l.ancestors.length
          ? l.ancestors.map((a) => `🕯️ *Gen ${a.gen}* — level ${a.level}, estate ${money(a.estate)}${a.heir ? `, left to ${a.heir}` : ""}`).join("\n")
          : `_The story starts here. *${E.p}retire* at level ${RETIRE_LEVEL} or ${money(RETIRE_WORTH)} to begin the next chapter._`)
      );
    },
  }),
];
