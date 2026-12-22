const define = require("../../economy/define");
const core = require("../../economy/core");
const world = require("../../economy/world");
const social = require("../../economy/social");
const { HOUR, DAY, PROJECTS } = require("../../economy/data");

const { C, fail, money } = core;

const CREATE_COST = 10_000;
const BASE_MEMBERS = 10;
const INVITE_TTL = DAY;

const rankOf = (t, u) => (t.leader === u.id ? 2 : t.officers.includes(u.id) ? 1 : 0);
const RANKS = ["", "⭐ officer", "👑 leader"];
const maxMembers = (t, now) => BASE_MEMBERS + world.teamPerks(t, now).members;

async function need(E, rank = 0) {
  const t = await social.team(E);
  if (!t) {
    E.me.teamId = null;
    fail(`👥 You're not in a team. *${E.p}teamup create <name>* or ask a friend for an invite.`);
  }
  if (rankOf(t, E.me) < rank) fail(rank === 2 ? "❌ Only the team leader can do that." : "❌ Only the leader and officers can do that.");
  return t;
}

/** The team member a command is aimed at. */
async function member(E, t, args, usage) {
  const { user } = await core.needOther(E, usage, { args });
  if (user.teamId !== t.id) fail(`❌ ${user.username} isn't in *${t.name}*.`);
  return user;
}

const findProject = (text) => {
  const q = String(text || "").toLowerCase();
  return Object.keys(PROJECTS).find((id) => id === q || PROJECTS[id].name.toLowerCase() === q);
};

function projectStatus(t, id, now) {
  const b = t?.builds[id];
  if (!b) return "";
  return b.doneAt <= now ? "✅ built" : `🏗️ ready in ${core.dur(b.doneAt - now)}`;
}

async function join(E, t) {
  if (E.me.teamId) fail(`❌ You're already in a team. *${E.p}teamup leave* first.`);
  if (t.members.length >= maxMembers(t, E.now)) fail(`❌ *${t.name}* is full.`);
  t.members.push(E.me.id);
  delete t.invites[E.me.id];
  E.me.teamId = t.id;
  return `🎉 ${E.at(E.me)} joined *${t.name}*! (${t.members.length}/${maxMembers(t, E.now)})`;
}

const SUBS = {
  async info(E) {
    const t = await social.team(E);
    if (!t) {
      return (
        `👥 *Teams*\n\nPool money, build projects and earn perks for everyone.\n\n` +
        `*${E.p}teamup create <name>* — ${money(CREATE_COST)}\n*${E.p}teamup accept* — join a team that invited you\n*${E.p}teamup top* — the leaderboard`
      );
    }
    const people = [];
    for (const id of t.members) {
      const u = await E.tx.get(C.USERS, id);
      if (u) people.push({ u, rank: rankOf(t, u) });
    }
    people.sort((a, b) => b.rank - a.rank);
    return (
      `👥 *${t.name}*\n${t.settings.motto ? `_"${t.settings.motto}"_\n` : ""}\n` +
      `🏦 ${money(t.bank)} · 💎 worth ${money(world.teamValue(t))}\n👤 ${t.members.length}/${maxMembers(t, E.now)} members · ${t.settings.open ? "open to join" : "invite only"}\n\n` +
      people.map(({ u, rank }) => `• *${u.username}* ${RANKS[rank]}`).join("\n") +
      `\n\n_${E.p}teamup fund · projects · build · assets · balance_`
    );
  },

  async create(E, args) {
    const { me, tx } = E;
    if (me.teamId && (await social.team(E))) fail(`❌ You're already in a team. *${E.p}teamup leave* first.`);
    const name = args.join(" ").trim();
    if (!name) return `*${E.p}teamup create <name>*\nIt costs ${money(CREATE_COST)}.`;
    if ([...name].length < 3 || [...name].length > 24) fail("❌ Team names are 3 to 24 characters.");
    const teams = Object.values(await tx.scan(C.TEAMS));
    if (teams.some((t) => t.name.toLowerCase() === name.toLowerCase())) fail(`❌ There's already a team called *${name}*.`);
    core.take(me, CREATE_COST, `Founded ${name}`);
    const id = core.newId("t");
    tx.set(C.TEAMS, id, {
      id, name, leader: me.id, officers: [], members: [me.id], bank: 0, at: E.now, invites: {}, builds: {},
      contrib: {}, ledger: [], settings: { open: false, withdraw: "leader", motto: "" },
    });
    me.teamId = id;
    await core.news(tx, `👥 ${me.username} founded the team *${name}*.`);
    return `🎉 *${name}* is born!\nInvite people with *${E.p}teamup invite @user*, then fund a project: *${E.p}teamup projects*`;
  },

  async invite(E, args) {
    const t = await need(E, 1);
    const { user } = await core.needOther(E, `${E.p}teamup invite @user`, { args });
    if (user.teamId === t.id) fail(`✅ ${user.username} is already in *${t.name}*.`);
    if (t.members.length >= maxMembers(t, E.now)) fail(`❌ *${t.name}* is full.`);
    for (const [id, at] of Object.entries(t.invites)) if (E.now - at > INVITE_TTL) delete t.invites[id];
    t.invites[user.id] = E.now;
    return `📨 ${E.at(user)}, ${E.at(E.me)} invited you to join *${t.name}*!\n\n*${E.p}teamup accept ${t.name}* _(24 hours)_`;
  },

  async accept(E, args) {
    const name = args.join(" ").trim().toLowerCase();
    const teams = Object.values(await E.tx.scan(C.TEAMS));
    const invited = (t) => E.now - (t.invites[E.me.id] || 0) < INVITE_TTL;
    const options = teams.filter((t) => (name ? t.name.toLowerCase() === name && (invited(t) || t.settings.open) : invited(t)));
    if (!options.length) {
      fail(name ? `❌ No invite from a team called "${args.join(" ")}", and it isn't open to join.` : "📭 You have no team invites.");
    }
    if (options.length > 1) return `📨 You have several invites. Which one?\n${options.map((t) => `• *${E.p}teamup accept ${t.name}*`).join("\n")}`;
    return join(E, await E.tx.get(C.TEAMS, options[0].id));
  },

  async fund(E, args) {
    const t = await need(E);
    const amount = core.needAmount(args[0], E.me.wallet, `${E.p}teamup fund 5000`, "put in");
    core.take(E.me, amount, `Funded ${t.name}`, { spent: false });
    t.bank += amount;
    t.contrib[E.me.id] = (t.contrib[E.me.id] || 0) + amount;
    social.teamLog(t, amount, `${E.me.username} funded`);
    return `💪 *+${money(amount)}* for *${t.name}*! Team bank: *${money(t.bank)}*`;
  },

  async balance(E) {
    const t = await need(E);
    const top = [];
    for (const [id, n] of Object.entries(t.contrib).sort((a, b) => b[1] - a[1]).slice(0, 10)) {
      const u = await E.tx.get(C.USERS, id);
      if (u) top.push(`• ${u.username} — ${money(n)}`);
    }
    const recent = t.ledger.slice(0, 6).map((l) => `${l.a >= 0 ? "🟢 +" : "🔴 −"}${money(Math.abs(l.a))} ${l.n} _${core.ago(l.t)}_`);
    return `🏦 *${t.name}* — *${money(t.bank)}*` + (top.length ? `\n\n*Top contributors*\n${top.join("\n")}` : "") + (recent.length ? `\n\n*Recent*\n${recent.join("\n")}` : "");
  },

  async withdraw(E, args) {
    const t = await need(E);
    if (rankOf(t, E.me) < (t.settings.withdraw === "officers" ? 1 : 2)) {
      fail(`❌ Only ${t.settings.withdraw === "officers" ? "the leader and officers" : "the leader"} can withdraw.`);
    }
    const amount = core.needAmount(args[0], t.bank, `${E.p}teamup withdraw 5000`, "withdraw");
    t.bank -= amount;
    social.teamLog(t, -amount, `${E.me.username} withdrew`);
    core.give(E.me, amount, `From ${t.name}`, { earned: false });
    return `🏦 ${E.at(E.me)} withdrew *${money(amount)}* from *${t.name}*. Left: ${money(t.bank)}`;
  },

  async projects(E) {
    const t = await social.team(E);
    return (
      `🏗️ *Team projects*\n\n` +
      Object.entries(PROJECTS).map(([id, p]) =>
        `${p.emoji} *${p.name}* — ${money(p.cost)} · ${p.hours}h ${projectStatus(t, id, E.now)}\n     _${id}_ · ${p.desc}`).join("\n") +
      `\n\n*${E.p}teamup build <project>*${t ? ` · Team bank: ${money(t.bank)}` : ""}`
    );
  },

  async project(E, args) {
    const id = findProject(args.join(" "));
    if (!id) fail(`Which project? ${Object.keys(PROJECTS).join(", ")}`);
    const p = PROJECTS[id];
    const t = await social.team(E);
    const b = t?.builds[id];
    const progress = b ? core.bar(Math.min(1, (E.now - b.at) / (b.doneAt - b.at)), 1) : null;
    return (
      `${p.emoji} *${p.name}*\n_${p.desc}_\n\nCost: *${money(p.cost)}*\nBuild time: ${p.hours} hours\n` +
      (b ? `Status: ${projectStatus(t, id, E.now)}\n${progress}` : t ? `Team bank: ${money(t.bank)} ${t.bank >= p.cost ? `— ready to *${E.p}teamup build ${id}*` : `(${core.bar(t.bank, p.cost)})`}` : "")
    );
  },

  async build(E, args) {
    const t = await need(E, 1);
    const id = findProject(args.join(" "));
    if (!id) fail(`Build what? e.g. *${E.p}teamup build clubhouse*\nSee *${E.p}teamup projects*`);
    const p = PROJECTS[id];
    if (t.builds[id]) fail(`${p.emoji} ${p.name}: ${projectStatus(t, id, E.now)}`);
    if (Object.values(t.builds).some((b) => b.doneAt > E.now)) fail("🏗️ Your builders are busy — one project at a time.");
    if (t.bank < p.cost) fail(`❌ The ${p.name} costs *${money(p.cost)}*; the team bank has ${money(t.bank)}.\nEveryone can chip in: *${E.p}teamup fund <amount>*`);
    t.bank -= p.cost;
    t.builds[id] = { at: E.now, doneAt: E.now + p.hours * HOUR };
    social.teamLog(t, -p.cost, `Building ${p.name}`);
    await core.news(E.tx, `🏗️ *${t.name}* started building a ${p.name}.`);
    return `🏗️ *${t.name}* is building a ${p.emoji} *${p.name}*!\nReady in *${p.hours} hours*. ${p.desc}.`;
  },

  async assets(E) {
    const t = await need(E);
    const ids = Object.keys(t.builds).filter((id) => PROJECTS[id]);
    if (!ids.length) return `🏗️ Nothing built yet. See *${E.p}teamup projects*`;
    return (
      `💎 *${t.name}'s assets*\n\n` +
      ids.map((id) => `${PROJECTS[id].emoji} *${PROJECTS[id].name}* — ${projectStatus(t, id, E.now)}\n     _${PROJECTS[id].desc}_`).join("\n") +
      `\n\nTeam value: *${money(world.teamValue(t))}*`
    );
  },

  async promote(E, args) {
    const t = await need(E, 2);
    const user = await member(E, t, args.filter((a) => a.toLowerCase() !== "leader"), `${E.p}teamup promote @user`);
    if (!t.officers.includes(user.id)) {
      t.officers.push(user.id);
      return `⭐ ${E.at(user)} is now an officer of *${t.name}*.\n_To hand over leadership: ${E.p}teamup promote @user leader_`;
    }
    if (!args.some((a) => a.toLowerCase() === "leader")) {
      fail(`⭐ ${user.username} is already an officer.\nTo hand over the team: *${E.p}teamup promote @user leader*`);
    }
    t.officers = t.officers.filter((id) => id !== user.id);
    t.officers.push(E.me.id);
    t.leader = user.id;
    return `👑 ${E.at(user)} now leads *${t.name}*! ${E.at(E.me)} steps back to officer.`;
  },

  async demote(E, args) {
    const t = await need(E, 2);
    const user = await member(E, t, args, `${E.p}teamup demote @user`);
    if (!t.officers.includes(user.id)) fail(`❌ ${user.username} isn't an officer.`);
    t.officers = t.officers.filter((id) => id !== user.id);
    return `${E.at(user)} is a regular member again.`;
  },

  async kick(E, args) {
    const t = await need(E, 1);
    const user = await member(E, t, args, `${E.p}teamup kick @user`);
    if (rankOf(t, user) >= rankOf(t, E.me)) fail("❌ You can only remove people ranked below you.");
    await social.leaveTeam(E, user);
    return `👢 ${E.at(user)} was removed from *${t.name}*.`;
  },

  async settings(E, args) {
    const t = await need(E);
    const [key, ...rest] = args;
    const value = rest.join(" ").trim();
    if (!key) {
      return (
        `⚙️ *${t.name} settings*\n\nOpen to join : *${t.settings.open ? "yes" : "no"}*\nWithdrawals  : *${t.settings.withdraw === "officers" ? "leader and officers" : "leader only"}*\nMotto        : ${t.settings.motto || "—"}\n\n` +
        `*${E.p}teamup settings open on|off*\n*${E.p}teamup settings withdraw leader|officers*\n*${E.p}teamup settings motto <text>*`
      );
    }
    if (rankOf(t, E.me) < 2) fail("❌ Only the team leader can change settings.");
    switch (key.toLowerCase()) {
      case "open":
        if (!/^(on|off)$/i.test(value)) fail("❌ Use *on* or *off*.");
        t.settings.open = value.toLowerCase() === "on";
        return `✅ *${t.name}* is now ${t.settings.open ? `open — anyone can *${E.p}teamup accept ${t.name}*` : "invite only"}.`;
      case "withdraw":
        if (!/^(leader|officers)$/i.test(value)) fail("❌ Use *leader* or *officers*.");
        t.settings.withdraw = value.toLowerCase();
        return `✅ Withdrawals: ${t.settings.withdraw === "officers" ? "leader and officers" : "leader only"}.`;
      case "motto":
        if ([...value].length > 80) fail("❌ Keep the motto under 80 characters.");
        t.settings.motto = value.replace(/\s+/g, " ");
        return t.settings.motto ? `✅ Motto: _"${t.settings.motto}"_` : "✅ Motto cleared.";
      default:
        return fail("❌ Settings are: open, withdraw, motto.");
    }
  },

  async leave(E, args) {
    const t = await need(E);
    const last = t.members.length === 1;
    if (last && (args[0] || "").toLowerCase() !== "confirm") {
      return `⚠️ You're the last member, so *${t.name}* will be disbanded and its projects lost. You keep the ${money(t.bank)} in the bank.\n\nSure? *${E.p}teamup leave confirm*`;
    }
    const { heir, disbanded, refund } = await social.leaveTeam(E, E.me);
    if (disbanded) return `👋 *${t.name}* is no more.${refund ? ` ${money(refund)} went back to your wallet.` : ""}`;
    return `👋 ${E.at(E.me)} left *${t.name}*.${heir ? ` 👑 ${E.at(heir)} takes over.` : ""}`;
  },

  async top(E) {
    const teams = Object.values(await E.tx.scan(C.TEAMS)).map((t) => ({ t, v: world.teamValue(t) })).sort((a, b) => b.v - a.v);
    if (!teams.length) return `👥 No teams yet. Be the first: *${E.p}teamup create <name>*`;
    return `🏆 *Top teams*\n\n` + teams.slice(0, 10).map(({ t, v }, i) => `${["🥇", "🥈", "🥉"][i] || `${i + 1}.`} *${t.name}* — ${money(v)} · ${t.members.length} 👤`).join("\n");
  },
};

module.exports = [
  define({
    name: "teamup",
    aliases: ["team"],
    desc: "Teams: pool money and build projects together",
    usage: ".teamup create|invite|accept|fund|balance|withdraw|projects|project|build|assets|promote|settings|leave|top",
    run: async (E) => {
      const sub = (E.args[0] || "info").toLowerCase();
      if (!Object.hasOwn(SUBS, sub)) return `👥 *${E.p}teamup* …\n${Object.keys(SUBS).map((s) => `• ${s}`).join("\n")}`;
      return SUBS[sub](E, E.args.slice(1));
    },
  }),
];
