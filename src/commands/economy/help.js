const define = require("../../economy/define");
const core = require("../../economy/core");
const world = require("../../economy/world");
const social = require("../../economy/social");
const sporty = require("../../economy/sporty");
const { findParticipant, identitiesOf } = require("../../lib/ctx");
const S = require("../../settings");
const db = require("../../db");

const { C, fail, money } = core;

const GUIDE = [
  ["Earn", ".daily .weekly .job then .work · .beg .fish .hunt .mine .quests"],
  ["Bank", ".bank .deposit .withdraw (.personaldeposit/.personalwithdraw) .give @user <amt> (2% fee) .loan .repay .credit .statement .interest"],
  ["Games", ".bj <amt> then .hit .stand .double · .flip <amt> (double or nothing) · .sporty then .sporty <team> <amt> (football and basketball)"],
  ["Shop", ".dailyshop .buydaily .cars .weapons .blackmarket .buyblack .items .auction <item> .auctions .trade @user"],
  ["Business", ".business kinds|create|list|info|fund|collect|upgrade|hire|fire|payroll|statement|close"],
  ["Property", ".properties .buyprop .sellprop .insure"],
  ["Invest", ".stocks .buystock .sellstock .portfolio .treasury"],
  ["Love", ".date .accept .love .kiss .makelove .gift .trip .engage .propose .marry .relationship .divorce"],
  ["Joint", ".jointdeposit .jointwithdraw .jointbalance .jointpay .jointsettings .jointassets .approve .deny"],
  ["Family", ".family .havechild .adopt .beneficiary .retire .legacy"],
  ["Team", ".teamup (create|invite|accept|fund|balance|withdraw|projects|project|build|assets|promote|settings|leave|top)"],
  ["Crime (game only)", ".steal .mug .blackmail then .confirm · .rob @user [car] then others .join · .heist (₲500k bank job) with .supplies .join .bail · .court .verdict · .wanted .crimeprofile .crimehistory"],
  ["World", ".top [group|weekly|bank|level|business|couples|teams|families] .networth .economyweather .news .npc .vibe .p (your card) .bal (your money) .certificate"],
  ["Levels", "every 50 commands is a level, with a bonus and new jobs along the way · .p .top level"],
  ["Account", ".register <username> .search @username .edprofile .username .optout"],
];

/** Let someone who opted out register again without the wait. Without a name, yourself. */
async function rejoin(E) {
  const { ctx, tx } = E;
  // They have no account to look up, only the WhatsApp identities they left with.
  const typed = E.args.slice(1).filter((a) => !a.startsWith("@")).join("").replace(/\D/g, "");
  const [jid] = [...core.pointedAt(ctx), ...(typed ? [`${typed}@s.whatsapp.net`] : [])];
  const member = jid && findParticipant(ctx.participants, [jid]);
  const ids = jid ? [jid, ...(member ? identitiesOf(member) : [])] : ctx.senderIds?.length ? ctx.senderIds : [ctx.sender];

  const left = (await tx.get(C.WORLD, "left")) || {};
  const known = ids.find((id) => core.own(left, id));
  if (!known) fail(`✅ ${jid ? "They aren't" : "You aren't"} waiting to rejoin. *${E.p}register <username>* works right away.`);
  // Everything a person is known by was written down at the same moment.
  const at = left[known];
  for (const id of Object.keys(left)) if (left[id] === at) delete left[id];
  if (jid) E.mentions.add(jid);
  return `✅ ${jid ? `@${core.numberOf(jid)}` : "You"} can join again now: *${E.p}register <username>*`;
}

module.exports = [
  {
    name: "economy",
    aliases: ["eco", "ecohelp"],
    category: "Economy",
    desc: "Every economy command, by section",
    usage: ".economy",
    permission: "public",
    react: false,
    execute: async (ctx) => {
      const withPrefix = (text) => text.replace(/(^|[\s(/])\.(?=[a-z])/g, `$1${ctx.prefix}`);
      return ctx.reply(
        `💸 *${S.ECONOMY_NAME}*\n${GUIDE.map(([title, text]) => `*${title}:* ${withPrefix(text)}`).join("\n")}\n\n` +
          `_New here? ${ctx.prefix}register <username>_`
      );
    },
  },

  define({
    name: "ecoadmin",
    desc: "Fix balances and accounts (owner)",
    usage: ".ecoadmin give|take|level|reset @user [n]  |  .ecoadmin rejoin [@user]  |  .ecoadmin stats",
    permission: "owner",
    guest: true,
    run: async (E) => {
      const sub = (E.args[0] || "").toLowerCase();
      if (sub === "stats") {
        const users = Object.values(await E.tx.scan(C.USERS));
        const s = await world.state(E.tx);
        const week = E.now - 7 * 86_400_000;
        return (
          `🛠️ *Economy stats*\n\nPlayers      : ${users.length}\nActive (7d)  : ${users.filter((u) => u.seen > week).length}\n` +
          `Coins held   : ${money(users.reduce((a, u) => a + u.wallet + u.bank, 0))}\nTreasury     : ${money(s.treasury)}\n` +
          `Couples      : ${Object.keys(await E.tx.scan(C.COUPLES)).length}\nTeams        : ${Object.keys(await E.tx.scan(C.TEAMS)).length}\n` +
          `Businesses   : ${users.reduce((a, u) => a + core.businessesOf(u).length, 0)}\nMode         : ${(await db.get("mode")) || S.MODE}`
        );
      }
      if (sub === "rejoin") return rejoin(E);
      if (!["give", "take", "level", "reset"].includes(sub)) {
        return `🛠️ *${E.p}ecoadmin give @user 5000*\n*${E.p}ecoadmin take @user 5000*\n*${E.p}ecoadmin level @user 10*\n*${E.p}ecoadmin reset @user* — wipe their progress, keep the account\n*${E.p}ecoadmin rejoin @user* — let someone who opted out back in now\n*${E.p}ecoadmin stats*`;
      }

      const { user, rest } = await core.needTarget(E, `${E.p}ecoadmin ${sub} @user${sub === "reset" ? "" : " 5000"}`, { args: E.args.slice(1) });
      if (sub === "reset") {
        await social.closeAll(E, user);
        await sporty.forget(E.tx, user.id);
        const fresh = core.newUser(user.id, user.username, user.jid, user.name);
        for (const key of ["ids", "bio", "emoji", "created", "seen", "employer", "coupleId", "teamId", "children"]) fresh[key] = user[key];
        E.tx.set(C.USERS, user.id, fresh);
        return `♻️ ${E.at(fresh)} starts over with ${money(fresh.wallet)}.`;
      }
      const n = core.parseAmount(rest[0], user.wallet + user.bank);
      if (!n) fail("❌ How much?");
      if (sub === "level") {
        if (n > 1000) fail("❌ Pick a level from 1 to 1000.");
        core.setLevel(user, n);
        return `⭐ ${E.at(user)} is now level *${n}*.`;
      }
      if (sub === "give") core.give(user, n, "From the owner", { earned: false });
      const done = sub === "give" ? n : core.seize(user, n, "Removed by the owner");
      return `✅ ${sub === "give" ? "Gave" : "Took"} *${money(done)}* ${sub === "give" ? "to" : "from"} ${E.at(user)}.`;
    },
  }),
];
