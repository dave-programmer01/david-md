const core = require("./core");
const world = require("./world");
const crime = require("./crime");
const { numberOf } = require("../lib/ctx");

/**
 * Turns an economy command into a registry command.
 *
 * `run(E)` returns the reply. It works on a transaction: throw (or call
 * core.fail) at any point and nothing it touched is saved. The reply is sent
 * only after the commit and outside the lock, so a slow send never holds up
 * anyone else's command.
 *
 * Every command that works also counts toward the player's next level.
 *
 * E: { ctx, tx, me, now, p (prefix), args, at(user) → "@number", notes[] }
 */
async function execute(ctx, def) {
  const E = {
    ctx,
    p: ctx.prefix,
    args: ctx.args,
    now: Date.now(),
    me: null,
    notes: [],
    mentions: new Set(),
    at(user) {
      E.mentions.add(user.jid);
      return `@${numberOf(user.jid)}`;
    },
  };

  let reply;
  const afters = [];
  try {
    reply = await core.exclusive(async () => {
      // A bad auction or trial record must not take every command down with it.
      try {
        afters.push(await world.runTick());
      } catch (err) {
        console.error("Economy tick failed:", err);
      }

      const tx = new core.Tx();
      E.tx = tx;
      E.now = Date.now();
      E.me = await core.self(tx, ctx);
      if (E.me) await world.maintain(E, E.me);
      else if (!def.guest) {
        core.fail(
          `👋 You're not in the economy yet, ${ctx.pushName}!\n\nPick a username and join:\n*${E.p}register <username>*`
        );
      }

      if (E.me && crime.OUTSIDE.has(def.name) && crime.jailed(E.me, E.now)) {
        core.fail(
          `🚔 You're in jail for another *${core.dur(E.me.jail - E.now)}*.\n` +
            `Serve your time, or get out now for *${core.money(crime.BAIL)}*: *${E.p}bail*`
        );
      }

      const out = await def.run(E);
      // Only commands that worked get here: a cooldown or a typo doesn't count.
      // The account may be gone (.optout) or replaced (.ecoadmin reset) by now.
      if (E.me && (await tx.get(core.C.USERS, E.me.id)) === E.me) {
        const levelUp = core.countCommand(E.me, E.p);
        if (levelUp) tx.after(() => core.notify(ctx.chat, levelUp, [E.me.jid]));
      }
      await tx.commit();
      afters.push(tx);
      return out;
    });
  } catch (err) {
    if (!(err instanceof core.EcoError)) throw err;
    E.notes = [];
    E.mentions = new Set(err.mentions);
    reply = err.message;
  }

  if (reply) {
    const text = [typeof reply === "string" ? reply : reply.text, ...E.notes].join(E.notes.length ? "\n\n" : "");
    await ctx.reply({ text, mentions: [...E.mentions] });
  }
  for (const tx of afters) await core.runAfters(tx);
}

module.exports = function define(def) {
  return {
    name: def.name,
    aliases: def.aliases || [],
    category: "Economy",
    desc: def.desc,
    usage: def.usage,
    permission: def.permission || "public",
    // Two extra reaction messages per command is a lot in a busy community
    // group, and these reply instantly anyway.
    react: false,
    execute: (ctx) => execute(ctx, def),
  };
};
