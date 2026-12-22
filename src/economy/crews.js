const core = require("./core");

const { C } = core;

/**
 * Plans that other people can `.join` before they go off. Stored rather than
 * held in memory, so a restart in the middle delays a job instead of losing it.
 * Each kind is a record of chat -> { chat, leader, crew: [ids], goesAt, … }.
 */
const KINDS = { rob: "robberies", heist: "bankHeists" };

const all = async (tx, kind) => (await tx.get(C.WORLD, KINDS[kind])) || tx.set(C.WORLD, KINDS[kind], {});
const at = async (tx, kind, chat) => core.own(await all(tx, kind), chat) || null;

/** The accounts still behind a plan, leader first. */
async function members(tx, plan) {
  const crew = [];
  for (const id of plan.crew) {
    const u = await tx.get(C.USERS, id);
    if (u) crew.push(u);
  }
  return crew;
}

/** Whether someone is already signed up for anything, in any chat. */
async function busy(tx, userId) {
  for (const kind of Object.keys(KINDS)) {
    if (Object.values(await all(tx, kind)).some((plan) => plan.crew.includes(userId))) return true;
  }
  return false;
}

/** Collects who an announcement mentions while it is being written. */
function tagger() {
  const mentions = [];
  const tag = (u) => {
    if (!mentions.includes(u.jid)) mentions.push(u.jid);
    return `@${core.numberOf(u.jid)}`;
  };
  return { mentions, tag };
}

/** Carry out every plan of a kind whose time has come. */
async function settle(tx, kind, launch, now) {
  for (const plan of Object.values((await tx.get(C.WORLD, KINDS[kind])) || {})) {
    if (plan.goesAt > now) continue;
    const { text, mentions } = await launch(tx, plan, now);
    tx.after(() => core.notify(plan.chat, text, mentions));
  }
}

module.exports = { KINDS, all, at, members, busy, tagger, settle };
