const define = require("../../economy/define");
const core = require("../../economy/core");
const world = require("../../economy/world");
const heist = require("../../economy/heist");
const { checkTarget } = require("../../economy/crime");
const { MIN, ITEMS } = require("../../economy/data");
const registry = require("../../lib/registry");

const { C, fail } = core;

const REPLAN = 10 * MIN; // so one player can't keep calling out the same group

const rideText = (id) => `${heist.rideOf(id).emoji} ${id ? heist.rideOf(id).name : "on foot"}`;

/** Things that keep someone out of any crew, whoever planned it. */
async function checkFree(E, target) {
  const { me, now } = E;
  if (Object.values(await heist.all(E.tx)).some((h) => h.crew.includes(me.id))) fail("❌ You're already in a crew. One heist at a time.");
  const wait = (me.cd.rob || 0) + heist.COOLDOWN - now;
  if (wait > 0) fail(`⏳ Lie low for *${core.dur(wait)}* before another heist.`);
  checkTarget(E, target);
}

/** The open heist as the group sees it. */
async function lobby(E, h) {
  const crew = await heist.crewOf(E.tx, h);
  const target = await E.tx.get(C.USERS, h.target);
  if (!target || crew[0]?.id !== h.leader) return "🚫 This heist is about to be called off — somebody left the economy.";
  const free = h.seats - crew.length;
  return (
    `Target: *${target.username}*\nRide: *${rideText(h.vehicle)}* — ${h.seats} seats\n` +
    `Crew (${crew.length}/${h.seats}):\n` +
    crew.map((u) => {
      const weapon = heist.weaponOf(u);
      return `• ${u.username}${u.id === h.leader ? " _(driver)_" : ""}${weapon ? ` ${core.itemLabel(weapon)}` : ""}`;
    }).join("\n") +
    `\n\nChance of success: *${Math.round(heist.odds(crew, target, h.vehicle, E.now) * 100)}%*\n` +
    `${free ? `*${E.p}join* — ${free} seat${free === 1 ? "" : "s"} left. ` : "The car is full. "}` +
    `It goes off in *${core.dur(h.goesAt - E.now)}*`
  );
}

/** "van" -> the car to take. With nothing typed, the roomiest one they own. */
function pickRide(E, text) {
  const cars = heist.carsOf(E.me);
  if (!text) return cars[0] || null;
  if (/^(on )?(foot|walk|walking)$/i.test(text)) return null;
  const id = core.findItem(text);
  if (id && cars.includes(id)) return id;
  if (id && ITEMS[id].kind === "vehicle") fail(`❌ You don't have a ${ITEMS[id].name}. See *${E.p}cars*`);
  return fail(
    `❌ I don't know the car "${text}".\n` +
      (cars.length ? `You have: ${cars.map((c) => core.itemLabel(c)).join(", ")}` : `You don't have a car yet — see *${E.p}cars*`)
  );
}

const join = define({
  name: "join",
  desc: "Join the heist being planned in this group (game only)",
  usage: ".join",
  run: async (E) => {
    const { me, tx } = E;
    const h = await heist.at(tx, E.ctx.chat);
    if (!h) {
      fail(
        `🤷 There's no heist to join here. Start one with *${E.p}rob @user*` +
          (E.ctx.isOwner ? `\n_To add me to a group: ${E.p}join <invite link>_` : "")
      );
    }
    if (h.crew.includes(me.id)) fail("✅ You're already in the crew.");
    if (h.target === me.id) fail("😅 They're coming for *you*. You can't get in the car.");
    const target = await tx.get(C.USERS, h.target);
    if (!target) fail("❌ The target has left the economy.");
    if (h.crew.length >= h.seats) fail(`❌ No room — ${h.vehicle ? `the ${ITEMS[h.vehicle].name} seats` : "a crew on foot is"} ${h.seats}.`);
    await checkFree(E, target);
    h.crew.push(me.id);
    return `🙋 ${E.at(me)} is in!\n\n${await lobby(E, h)}`;
  },
});

// `.join <invite link>` is how the owner adds the bot to a group, and it was
// here first, so a link still means that.
const joinHeist = join.execute;
join.execute = async (ctx) => {
  if (!/chat\.whatsapp\.com\//i.test(ctx.text || "")) return joinHeist(ctx);
  const joinGroup = registry.resolve("joingroup");
  const denial = require("../../handlers/message").checkPermission(joinGroup, ctx);
  return denial ? ctx.reply(denial) : joinGroup.execute(ctx);
};

module.exports = [
  define({
    name: "rob",
    aliases: ["heist"],
    desc: "Plan a heist on another player and gather a crew (game only)",
    usage: ".rob @user [car]  |  .rob go  |  .rob cancel  |  .rob leave",
    permission: "group",
    run: async (E) => {
      const { me, tx, now } = E;
      const chat = E.ctx.chat;
      const sub = (E.args[0] || "").toLowerCase();
      const open = await heist.at(tx, chat);

      if (["go", "cancel", "leave"].includes(sub)) {
        if (!open) fail(`🤷 No heist is being planned here. Start one with *${E.p}rob @user*`);
        if (sub === "leave" && open.leader !== me.id) {
          if (!open.crew.includes(me.id)) fail("❌ You're not in this crew.");
          open.crew = open.crew.filter((id) => id !== me.id);
          return `🚪 ${E.at(me)} got out of the car.\n\n${await lobby(E, open)}`;
        }
        if (open.leader !== me.id) fail("❌ Only the driver can do that.");
        if (sub !== "go") {
          delete (await heist.all(tx))[chat];
          return `🚫 ${E.at(me)} called off the heist.`;
        }
        if (open.crew.length < heist.MIN_CREW) fail(`❌ You need at least ${heist.MIN_CREW} people. Get someone to *${E.p}join*.`);
        const { text, mentions } = await heist.launch(tx, open, now);
        mentions.forEach((jid) => E.mentions.add(jid));
        return text;
      }

      if (open) {
        const plan = `🚨 *A heist is being planned here*\n\n${await lobby(E, open)}`;
        return open.leader === me.id ? `${plan}\n\n*${E.p}rob go* to leave now · *${E.p}rob cancel*` : plan;
      }

      if (!E.args.length && !E.ctx.quoted) {
        const cars = heist.carsOf(me);
        return (
          `🚨 *Heists*\n\n*${E.p}rob @user [car]* — plan one, then others *${E.p}join*\n\n` +
          `Your car decides how many fit:\n` +
          (cars.length ? cars.map((id) => `${core.itemLabel(id)} — ${ITEMS[id].desc}`).join("\n") : `👟 On foot — just you and one other. See *${E.p}cars*`) +
          `\n\nWeapons raise the odds: *${E.p}weapons*\n_The loot is split evenly. If you're caught, everyone is fined and loses the weapon they brought._`
        );
      }

      const { user, rest } = await core.needOther(E, `${E.p}rob @user`);
      const vehicle = pickRide(E, rest.join(" "));
      await checkFree(E, user);
      const healing = (user.cd.robbed || 0) + heist.RECOVERY - now;
      if (healing > 0) fail(`🚓 The police are still outside ${user.username}'s place. Try again in *${core.dur(healing)}*.`);
      const heists = await heist.all(tx);
      if (Object.values(heists).some((h) => h.target === user.id)) fail(`👀 Another crew is already after ${user.username}.`);
      if (user.wallet + user.bank < heist.FLOOR) fail(`🪙 ${user.username} doesn't have enough to be worth a heist.`);
      core.cooldown(me, "robplan", REPLAN, "You only just planned a heist");

      const h = { chat, leader: me.id, target: user.id, vehicle, seats: heist.rideOf(vehicle).seats, crew: [me.id], goesAt: now + heist.LOBBY_MS };
      heists[chat] = h;
      tx.after(() => world.wakeIn(heist.LOBBY_MS + 500));
      return (
        `🚨 *HEIST!* ${E.at(me)} is planning to rob ${E.at(user)}\n\n${await lobby(E, h)}\n\n` +
        `_${user.username}: most of what's in your bank is out of their reach, and a bodyguard stops them cold._\n` +
        `_Driver: ${E.p}rob go to leave now, ${E.p}rob cancel to call it off._`
      );
    },
  }),

  join,
];
