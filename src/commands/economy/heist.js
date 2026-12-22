const define = require("../../economy/define");
const core = require("../../economy/core");
const world = require("../../economy/world");
const heist = require("../../economy/heist");
const crews = require("../../economy/crews");
const crime = require("../../economy/crime");
const { joinRobbery } = require("./rob");
const { MIN, ITEMS } = require("../../economy/data");
const registry = require("../../lib/registry");

const { fail, money } = core;

const REPLAN = 10 * MIN; // after a plan nobody joined, which doesn't cost the day's heist

async function checkFree(E) {
  const { me } = E;
  if (await crews.busy(E.tx, me.id)) fail("❌ You're already in a crew. One job at a time.");
  if (core.level(me) < crime.MIN_LEVEL) fail(`🐣 You need to be *level ${crime.MIN_LEVEL}* for a life of (pretend) crime.`);
  const wait = (me.cd.heist || 0) + heist.COOLDOWN - E.now;
  if (wait > 0) fail(`⏳ You've done a heist already. You can do another in *${core.dur(wait)}*.`);
}

/** The plan as the group sees it: who's in, what's missing, and what to buy. */
async function lobby(E, h) {
  const crew = await crews.members(E.tx, h);
  if (crew[0]?.id !== h.leader) return "🚫 This heist is about to be called off — whoever planned it left the economy.";
  const { supplies, armed, car, odds } = heist.prepare(crew);
  const prices = Object.fromEntries(world.alwaysStocked(E.now, ["supply"]).map((x) => [x.id, x.price]));
  return (
    `*Crew (${crew.length}):* ${crew.map((u) => u.username).join(", ")}\n\n*Supplies*\n` +
    heist.SUPPLIES.map((id) =>
      supplies[id]
        ? `✅ ${core.itemLabel(id)} _(${supplies[id].username})_`
        : `❌ ${core.itemLabel(id)} +${Math.round(ITEMS[id].boost * 100)}% — *${E.p}buy ${id}* (${money(prices[id])})`).join("\n") +
    `\n${car ? "✅" : "❌"} 🚗 Getaway car   ${armed ? "✅" : "❌"} 🔫 Armed: ${armed}\n\n` +
    `Chance of success: *${Math.round(odds * 100)}%*\n*${E.p}join* to get in — it starts in *${core.dur(h.goesAt - E.now)}*`
  );
}

const join = define({
  name: "join",
  desc: "Join the heist or robbery being planned in this group (game only)",
  usage: ".join",
  run: async (E) => {
    const { me, tx } = E;
    const robbery = await crews.at(tx, "rob", E.ctx.chat);
    if (robbery) return joinRobbery(E, robbery);
    const h = await crews.at(tx, "heist", E.ctx.chat);
    if (!h) {
      fail(
        `🤷 There's nothing to join here. Start a *${E.p}heist*, or *${E.p}rob @user*` +
          (E.ctx.isOwner ? `\n_To add me to a group: ${E.p}join <invite link>_` : "")
      );
    }
    if (h.crew.includes(me.id)) fail("✅ You're already in the crew.");
    await checkFree(E);
    h.crew.push(me.id);
    return `🙋 ${E.at(me)} is in!\n\n${await lobby(E, h)}`;
  },
});

// `.join <invite link>` is how the owner adds the bot to a group, and it was
// here first, so a link still means that.
const joinCrew = join.execute;
join.execute = async (ctx) => {
  if (!/chat\.whatsapp\.com\//i.test(ctx.text || "")) return joinCrew(ctx);
  const joinGroup = registry.resolve("joingroup");
  const denial = require("../../handlers/message").checkPermission(joinGroup, ctx);
  return denial ? ctx.reply(denial) : joinGroup.execute(ctx);
};

module.exports = [
  define({
    name: "heist",
    aliases: ["bankheist"],
    desc: "Rob the bank with your group — ₲500,000 or jail (game only)",
    usage: ".heist  |  .heist go  |  .heist cancel  |  .heist leave",
    permission: "group",
    run: async (E) => {
      const { me, tx, now } = E;
      const chat = E.ctx.chat;
      const sub = (E.args[0] || "").toLowerCase();
      const open = await crews.at(tx, "heist", chat);

      if (["go", "cancel", "leave"].includes(sub)) {
        if (!open) fail(`🤷 No heist is being planned here. Start one with *${E.p}heist*`);
        if (sub === "leave" && open.leader !== me.id) {
          if (!open.crew.includes(me.id)) fail("❌ You're not in this crew.");
          open.crew = open.crew.filter((id) => id !== me.id);
          return `🚪 ${E.at(me)} backed out.\n\n${await lobby(E, open)}`;
        }
        if (open.leader !== me.id) fail("❌ Only whoever planned it can do that.");
        if (sub !== "go") {
          delete (await crews.all(tx, "heist"))[chat];
          return `🚫 ${E.at(me)} called off the heist.`;
        }
        if (open.crew.length < heist.MIN_CREW) fail(`❌ You need at least ${heist.MIN_CREW} people. Get someone to *${E.p}join*.`);
        const { text, mentions } = await heist.launch(tx, open, now);
        mentions.forEach((jid) => E.mentions.add(jid));
        return text;
      }

      if (open) {
        const plan = `🏦 *A bank heist is being planned here*\n\n${await lobby(E, open)}`;
        return open.leader === me.id ? `${plan}\n\n*${E.p}heist go* to start now · *${E.p}heist cancel*` : plan;
      }
      if (await crews.at(tx, "rob", chat)) fail(`🚨 A robbery is being planned here. Wait until it's over.`);

      await checkFree(E);
      core.cooldown(me, "heistplan", REPLAN, "You only just planned a heist");
      const h = { chat, leader: me.id, crew: [me.id], goesAt: now + heist.LOBBY_MS };
      (await crews.all(tx, "heist"))[chat] = h;
      tx.after(() => world.wakeIn(heist.LOBBY_MS + 500));
      return (
        `🏦 *BANK HEIST!* ${E.at(me)} is putting a crew together.\n\n` +
        `There's *${money(heist.VAULT)}* in the vault, split between everyone who joins. ` +
        `Get caught and you all go to jail for ${core.dur(crime.JAIL_MS)}.\n\n${await lobby(E, h)}\n\n` +
        `_One heist a day each. ${E.p}heist go starts it early, ${E.p}heist cancel calls it off._`
      );
    },
  }),

  join,

  define({
    name: "bail",
    desc: "Pay to get out of jail, or get someone else out (game only)",
    usage: ".bail  |  .bail @user",
    run: async (E) => {
      const { me, now } = E;
      // Someone in jail who just types .bail means themselves, whatever they're replying to.
      const self = !E.args.length && crime.jailed(me, now);
      const user = self ? me : (await core.target(E))?.user || me;
      if (!crime.jailed(user, now)) fail(user.id === me.id ? "😇 You're not in jail." : `😇 ${user.username} isn't in jail.`);
      core.take(me, crime.BAIL, user.id === me.id ? "Bail" : `Bail for ${user.username}`);
      await core.toTreasury(E.tx, crime.BAIL);
      delete user.jail;
      return user.id === me.id
        ? `🔓 ${E.at(me)} paid *${money(crime.BAIL)}* bail and walked out a free person.`
        : `🔓 ${E.at(me)} paid *${money(crime.BAIL)}* to get ${E.at(user)} out of jail. That's a friend.`;
    },
  }),
];
