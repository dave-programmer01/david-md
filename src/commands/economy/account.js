const define = require("../../economy/define");
const core = require("../../economy/core");
const world = require("../../economy/world");
const social = require("../../economy/social");
const { DAY } = require("../../economy/data");

const { C, fail, money } = core;

const NAME_RULE = /^[a-z0-9][a-z0-9_]{2,15}$/i;
const REJOIN_AFTER = 3 * DAY;
const RENAME_COST = 2500;

function checkName(name) {
  if (!NAME_RULE.test(name)) fail("❌ Usernames are 3–16 characters: letters, numbers and underscores, not starting with an underscore.");
  // An all-digit name would be read as an amount in ".give 5000 100".
  if (core.parseAmount(name, 1) !== null) fail("❌ That looks like an amount. Put some letters in your username.");
}

module.exports = [
  define({
    name: "register",
    aliases: ["joineco"],
    desc: "Join the economy with a username",
    usage: ".register <username>",
    guest: true,
    run: async (E) => {
      if (E.me) return `✅ You're already in as *${E.me.username}*. See your card with *${E.p}p*`;

      const name = (E.args[0] || "").replace(/^@/, "");
      if (!name) return `Pick a username to join:\n*${E.p}register <username>*\n\n_3–16 letters, numbers or underscores._`;
      checkName(name);
      if (await E.tx.get(C.NAMES, name.toLowerCase())) fail(`❌ *${name}* is taken. Try another.`);

      const ids = E.ctx.senderIds?.length ? E.ctx.senderIds : [E.ctx.sender];
      const left = (await E.tx.get(C.WORLD, "left")) || {};
      for (const jid of ids) {
        const wait = (left[jid] || 0) + REJOIN_AFTER - E.now;
        if (wait > 0) fail(`⏳ You opted out recently. You can rejoin in *${core.dur(wait)}*.\n_Left by mistake? The bot's owner can let you back in now with ${E.p}ecoadmin rejoin @you_`);
      }

      const user = core.newUser(core.newId("u"), name, E.ctx.sender, E.ctx.pushName);
      user.ids = [...ids];
      E.tx.set(C.USERS, user.id, user);
      E.tx.set(C.NAMES, name.toLowerCase(), user.id);
      for (const jid of ids) E.tx.set(C.IDS, jid, user.id);
      await core.news(E.tx, `👋 *${name}* joined the economy.`);

      return (
        `🎉 *Welcome, ${name}!*\n\n` +
        `You start with *${money(user.wallet)}*. Some first moves:\n` +
        `• *${E.p}daily* — free coins every day\n` +
        `• *${E.p}job* — pick a job, then *${E.p}work*\n` +
        `• *${E.p}fish*, *${E.p}hunt*, *${E.p}mine* — earn more\n` +
        `• *${E.p}deposit all* — keep it safe from thieves\n` +
        `• *${E.p}quests* — today's goals\n\n` +
        `Every command: *${E.p}economy*`
      );
    },
  }),

  define({
    name: "search",
    aliases: ["finduser"],
    desc: "Find a player by username",
    usage: ".search @username",
    guest: true,
    run: async (E) => {
      const query = (E.args[0] || "").replace(/^@/, "").toLowerCase();
      const found = await core.target(E);
      if (found) {
        const u = found.user;
        const team = await social.team(E, u);
        return (
          `🔎 ${u.emoji} *${u.username}* _(${u.name})_\n` +
          (u.bio ? `_${u.bio}_\n` : "") +
          `\nLevel ${core.level(u)} · Net worth ${money(world.netWorth(u, await world.state(E.tx), null, E.now).total)}` +
          (team ? `\nTeam: *${team.name}*` : "") +
          `\n\nFull card: *${E.p}p ${u.username}*`
        );
      }
      if (!query) return `Who are you looking for?\n*${E.p}search @username*`;

      const names = Object.keys(await E.tx.scan(C.NAMES)).filter((n) => n.includes(query)).sort();
      if (!names.length) return `🔎 Nobody called *${query}* here.`;
      return `🔎 *${names.length}* match${names.length === 1 ? "" : "es"} for "${query}":\n` + names.slice(0, 15).map((n) => `• ${n}`).join("\n");
    },
  }),

  define({
    name: "username",
    desc: "Change your username",
    usage: ".username <new name>",
    run: async (E) => {
      const { me, tx } = E;
      const name = (E.args[0] || "").replace(/^@/, "");
      if (!name) return `You're *${me.username}*.\nChange it with *${E.p}username <new name>* — costs ${money(RENAME_COST)}, once a week.`;
      checkName(name);
      const key = name.toLowerCase();
      const holder = await tx.get(C.NAMES, key);
      if (holder && holder !== me.id) fail(`❌ *${name}* is taken.`);
      core.cooldown(me, "rename", 7 * DAY, "You changed your name recently");
      core.take(me, RENAME_COST, "Username change");
      await core.toTreasury(tx, RENAME_COST);
      const old = me.username;
      tx.del(C.NAMES, old.toLowerCase());
      tx.set(C.NAMES, key, me.id);
      me.username = name;
      return `✅ *${old}* is now *${name}*.`;
    },
  }),

  define({
    name: "edprofile",
    aliases: ["editprofile"],
    desc: "Edit the bio and emoji on your card",
    usage: ".edprofile bio <text>  |  .edprofile emoji 🦊",
    run: async (E) => {
      const { me } = E;
      const [field, ...rest] = E.args;
      const value = E.ctx.text.slice((field || "").length).trim();
      switch ((field || "").toLowerCase()) {
        case "bio":
          if (!rest.length) return `Your bio: ${me.bio ? `_${me.bio}_` : "(empty)"}\nSet it with *${E.p}edprofile bio <text>*, or *${E.p}edprofile bio clear*`;
          if (value.toLowerCase() === "clear") {
            me.bio = "";
            return "✅ Bio cleared.";
          }
          if ([...value].length > 120) fail("❌ Keep it to 120 characters.");
          me.bio = value.replace(/\s+/g, " ");
          return `✅ Bio updated:\n_${me.bio}_`;
        case "emoji":
          if (!rest.length || !/\p{Extended_Pictographic}/u.test(rest[0]) || [...rest[0]].length > 8) {
            fail(`Send one emoji, e.g. *${E.p}edprofile emoji 🦊*`);
          }
          me.emoji = rest[0];
          return `✅ Your card now has ${me.emoji}`;
        default:
          return (
            `✏️ *Edit your card*\n\n` +
            `${me.emoji} *${me.username}*\n${me.bio ? `_${me.bio}_` : "_no bio yet_"}\n\n` +
            `*${E.p}edprofile bio <text>*\n*${E.p}edprofile emoji <emoji>*\n*${E.p}username <new name>*`
          );
      }
    },
  }),

  define({
    name: "optout",
    desc: "Leave the economy and delete your account",
    usage: ".optout",
    run: async (E) => {
      const { me, tx } = E;
      if ((E.args[0] || "").toLowerCase() !== "confirm") {
        return (
          `⚠️ *Leave the economy?*\n\n` +
          `This permanently deletes *${me.username}*: your coins, items, properties, businesses and stats. ` +
          `Your relationship ends, and you leave your team.\n\n` +
          `You won't be able to rejoin for ${core.dur(REJOIN_AFTER)}.\n\n` +
          `Sure? Send *${E.p}optout confirm*`
        );
      }

      const c = await social.couple(E);
      if (c) await social.dissolve(E, c);
      if (me.teamId) await social.leaveTeam(E, me);
      await social.closeAll(E, me);
      if (me.employer) await social.quitJob(E, me);

      const auctions = (await tx.get(C.WORLD, "auctions")) || {};
      for (const a of Object.values(auctions)) {
        if (a.seller === me.id) {
          const bidder = a.top && (await tx.get(C.USERS, a.top.by));
          if (bidder) core.give(bidder, a.top.amount, "Auction cancelled — bid refunded", { earned: false });
          delete auctions[a.id];
        } else if (a.top?.by === me.id) a.top = null;
      }

      // Kept only until the rejoin window closes, so leaving and re-registering
      // can't be used to collect the starting coins over and over.
      const left = (await tx.get(C.WORLD, "left")) || {};
      for (const [jid, at] of Object.entries(left)) if (E.now - at > REJOIN_AFTER) delete left[jid];
      for (const jid of me.ids) {
        left[jid] = E.now;
        tx.del(C.IDS, jid);
      }
      tx.set(C.WORLD, "left", left);
      tx.del(C.NAMES, me.username.toLowerCase());
      tx.del(C.USERS, me.id);
      return `👋 Your account is gone. Thanks for playing, *${me.username}*.`;
    },
  }),
];
