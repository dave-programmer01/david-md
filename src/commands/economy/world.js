const define = require("../../economy/define");
const core = require("../../economy/core");
const world = require("../../economy/world");
const social = require("../../economy/social");
const S = require("../../settings");
const { identitiesOf } = require("../../lib/ctx");
const { MIN, HOUR, DAY, NPCS, STOCKS, BUSINESSES, ITEMS, COMMANDS_PER_LEVEL } = require("../../economy/data");

const { C, fail, money, pick, rand } = core;

const MEDALS = ["🥇", "🥈", "🥉"];

/** Print a ranking, and where the player asking stands if they missed the top ten. */
function board(title, rows, show, mine) {
  rows.sort((a, b) => b.value - a.value);
  if (!rows.length) return `${title}\n\n_Nobody here yet._`;
  const lines = rows.slice(0, 10).map((r, i) => `${MEDALS[i] || `${i + 1}.`} *${r.name}* — ${show(r)}`);
  const at = mine ? rows.findIndex((r) => mine(r)) : -1;
  if (at >= 10) lines.push(`…\n${at + 1}. *${rows[at].name}* — ${show(rows[at])}`);
  return `${title}\n\n${lines.join("\n")}`;
}

async function allUsers(E) {
  const [users, couples, state] = [await E.tx.scan(C.USERS), await E.tx.scan(C.COUPLES), await world.state(E.tx)];
  const worth = (u) => world.netWorth(u, state, couples[u.coupleId] || null, E.now).total;
  return { users, list: Object.values(users), couples: Object.values(couples), worth };
}

const cash = (r) => money(r.value);
const isMe = (E) => (r) => r.id === E.me?.id;

const BOARDS = {
  async networth(E) {
    const { list, worth } = await allUsers(E);
    return board("🏆 *Richest players*\n_Net worth: money plus everything they own_", list.map((u) => ({ id: u.id, name: u.username, value: worth(u) })), cash, isMe(E));
  },
  async group(E) {
    if (!E.ctx.isGroup) fail("❌ That one only works inside a group.");
    const { users, worth } = await allUsers(E);
    const ids = await E.tx.scan(C.IDS);
    const here = new Set(E.ctx.participants.flatMap(identitiesOf).map((jid) => ids[jid]).filter((id) => users[id]));
    return board("🏆 *Richest in this group*", [...here].map((id) => ({ id, name: users[id].username, value: worth(users[id]) })), cash, isMe(E));
  },
  async weekly(E) {
    const { list } = await allUsers(E);
    const key = core.weekKey(E.now);
    const rows = list.filter((u) => u.week?.key === key && u.week.earned > 0).map((u) => ({ id: u.id, name: u.username, value: u.week.earned }));
    return board("📅 *Top earners this week*", rows, cash, isMe(E));
  },
  async bank(E) {
    const { list } = await allUsers(E);
    return board("🏦 *Biggest bank balances*", list.map((u) => ({ id: u.id, name: u.username, value: u.bank })), cash, isMe(E));
  },
  async level(E) {
    const { list } = await allUsers(E);
    return board("⭐ *Highest levels*", list.map((u) => ({ id: u.id, name: u.username, value: core.usesOf(u), u })), (r) => `level ${core.level(r.u)} _(${core.levelProgress(r.u)}/${COMMANDS_PER_LEVEL})_`, isMe(E));
  },
  async business(E) {
    const { list } = await allUsers(E);
    const rows = list.flatMap((u) => core.businessesOf(u).map((b) => ({
      id: u.id, name: `${BUSINESSES[b.kind].emoji} ${b.name}`, owner: u.username, value: world.bizState(b, E.now).value,
    })));
    return board("🏢 *Top businesses*", rows, (r) => `${money(r.value)} _(${r.owner})_`, isMe(E));
  },
  async couples(E) {
    const { users, couples, worth } = await allUsers(E);
    const rows = couples.filter((c) => users[c.a] && users[c.b]).map((c) => ({
      id: c.id, name: `${users[c.a].username} & ${users[c.b].username}`, stage: c.stage, value: worth(users[c.a]) + worth(users[c.b]),
    }));
    return board("💞 *Power couples*", rows, (r) => `${money(r.value)} ${social.STAGES[r.stage].emoji}`, (r) => r.id === E.me?.coupleId);
  },
  async teams(E) {
    const rows = Object.values(await E.tx.scan(C.TEAMS)).map((t) => ({ id: t.id, name: t.name, value: world.teamValue(t), n: t.members.length }));
    return board("👥 *Top teams*", rows, (r) => `${money(r.value)} · ${r.n} 👤`, (r) => r.id === E.me?.teamId);
  },
  async families(E) {
    const { list, couples } = await allUsers(E);
    const byId = Object.fromEntries(couples.map((c) => [c.id, c]));
    const rows = list
      .map((u) => ({ id: u.id, name: u.username, kids: social.childrenOf(u, byId[u.coupleId]).length, gen: u.legacy.gen }))
      .filter((r) => r.kids > 0 || r.gen > 1)
      .map((r) => ({ ...r, value: r.gen * 10 + r.kids }));
    return board("👪 *Greatest families*", rows, (r) => `generation ${r.gen}, ${r.kids} child${r.kids === 1 ? "" : "ren"}`, isMe(E));
  },
};

/** What an NPC does when you meet one. */
const ENCOUNTERS = [
  { weight: 34, run: async (E, n) => `"Here, you look like you need this." *+${money(core.earn(E, E.me, rand(100, 700), `Gift from ${n.name}`))}*` },
  { weight: 18, run: async (E) => {
    const id = pick(["rose", "coffee", "chocolate", "padlock", "clover", "energy"]);
    core.addItem(E.me, id);
    return `"I have no use for this any more." You got ${core.itemLabel(id)}!`;
  } },
  { weight: 18, run: async (E, n) => {
    return `They tell you their entire life story, then thank you for listening. *+${money(core.earn(E, E.me, rand(200, 500), `Listening to ${n.name}`))}*`;
  } },
  { weight: 15, run: async (E) => {
    const s = await world.state(E.tx);
    // Honest advice, as far as it goes: prices drift back toward normal.
    const cheap = Object.entries(STOCKS).map(([t, d]) => ({ t, r: s.stocks[t].price / d.base })).sort((a, b) => a.r - b.r)[0];
    return `"Psst… *${cheap.t}* looks cheap to me. Not financial advice."`;
  } },
  { weight: 15, run: async (E, n) => {
    const lost = Math.min(E.me.wallet, rand(50, 300));
    if (lost < 1) return `They check your pockets, sigh, and hand you a sandwich.`;
    core.take(E.me, lost, `Scammed by ${n.name}`);
    return `"Trust me, it's a sure thing!" It was not. *−${money(lost)}*`;
  } },
];

const line = (label, value) => `${label.padEnd(11)}: ${value}`;

module.exports = [
  define({
    name: "top",
    aliases: ["leaderboard", "lb"],
    desc: "Leaderboards",
    usage: ".top [group|weekly|bank|level|business|couples|teams|families]",
    guest: true,
    run: async (E) => {
      const key = (E.args[0] || "networth").toLowerCase();
      if (!Object.hasOwn(BOARDS, key)) return `🏆 Leaderboards:\n${Object.keys(BOARDS).map((k) => `• *${E.p}top${k === "networth" ? "" : ` ${k}`}*`).join("\n")}`;
      const others = Object.keys(BOARDS).filter((k) => k !== key && k !== "networth").join(" · ");
      return `${await BOARDS[key](E)}\n\n_${E.p}top ${others}_`;
    },
  }),

  define({
    name: "networth",
    aliases: ["nw"],
    desc: "What you're worth, piece by piece",
    usage: ".networth [@user]",
    run: async (E) => {
      const u = (await core.target(E))?.user || E.me;
      const { parts, total } = world.netWorth(u, await world.state(E.tx), await social.couple(E, u), E.now);
      const rows = Object.entries(parts).filter(([, v]) => v !== 0).map(([k, v]) => line(k, `${v < 0 ? "−" : ""}${money(Math.abs(v))}`));
      return `💎 *${u.username}'s net worth*\n\n${rows.join("\n") || "_Nothing at all!_"}\n\n*Total: ${total < 0 ? "−" : ""}${money(Math.abs(total))}*`;
    },
  }),

  define({
    name: "economyweather",
    aliases: ["ecoweather"],
    desc: "What the economy is doing, and what's next",
    usage: ".economyweather",
    guest: true,
    run: async (E) => {
      const w = world.weatherAt(E.now);
      const f = world.forecast(E.now);
      return (
        `${w.emoji} *Economy weather: ${w.name}*\n${w.desc}\n\n` +
        `💼 Income   : ${core.pct(w.income - 1)}\n🛒 Prices   : ${core.pct(w.prices - 1)}\n🏦 Interest : ×${w.interest}\n\n` +
        `🔭 In *${core.dur(f.in)}*: ${f.next.emoji} *${f.next.name}*` +
        (f.next.id === "storm" ? `\n⚠️ _Storm coming — *${E.p}insure* your property!_` : "")
      );
    },
  }),

  define({
    name: "news",
    desc: "The latest headlines from the economy",
    usage: ".news",
    guest: true,
    run: async (E) => {
      const list = (await E.tx.get(C.WORLD, "news")) || [];
      return list.length ? `📰 *The ${S.ECONOMY_NAME} Times*\n\n${list.slice(0, 10).map((n) => `• ${n.text} _${core.ago(n.t)}_`).join("\n")}` : "📰 No news yet. Go make some.";
    },
  }),

  define({
    name: "npc",
    desc: "Bump into a random character",
    usage: ".npc",
    run: async (E) => {
      core.cooldown(E.me, "npc", 20 * MIN, "The streets are empty");
      const n = pick(NPCS);
      const text = await core.weighted(ENCOUNTERS).run(E, n);
      core.quest(E, E.me, "npc");
      return `${n.emoji} You meet *${n.name}*.\n\n${text}`;
    },
  }),

  define({
    name: "vibe",
    desc: "Your vibe today — it changes your odds",
    usage: ".vibe [@user]",
    run: async (E) => {
      const u = (await core.target(E))?.user || E.me;
      const v = core.vibeOf(u, E.now);
      return `${v.emoji} *${u.username}'s vibe today: ${v.name}*\n${v.desc}\n\n_New vibe in ${core.dur(world.untilNext(E.now, DAY))}._`;
    },
  }),

  define({
    name: "p",
    aliases: ["profile", "card"],
    desc: "Your player card",
    usage: ".p [@user]",
    run: async (E) => {
      const u = (await core.target(E))?.user || E.me;
      const c = await social.couple(E, u);
      const partner = c && (await social.partnerOf(E, c, u));
      const team = await social.team(E, u);
      const lvl = core.level(u);
      const done = core.levelProgress(u);
      const owns = core.businessesOf(u);
      const { total } = world.netWorth(u, await world.state(E.tx), c, E.now);
      const wealth = Object.values(await E.tx.scan(C.USERS));
      const couples = await E.tx.scan(C.COUPLES);
      const state = await world.state(E.tx);
      const rank = 1 + wealth.filter((x) => x.id !== u.id && world.netWorth(x, state, couples[x.coupleId] || null, E.now).total > total).length;
      return (
        `╭═══〘 ${u.emoji} *${u.username}* 〙═══⊷❍\n` + (u.bio ? `┃ _${u.bio}_\n` : "") + `┃\n` +
        [
          `⭐ Level ${lvl}  ${core.bar(done, COMMANDS_PER_LEVEL, 8)}  ${done}/${COMMANDS_PER_LEVEL} commands`,
          `💎 Net worth *${money(total)}*  _(#${rank} of ${wealth.length})_`,
          `👛 ${money(u.wallet)}  ·  🏦 ${money(u.bank)}`,
          partner ? `${social.STAGES[c.stage].emoji} ${social.STAGES[c.stage].label} with *${partner.username}*` : "💔 Single",
          team ? `👥 Team *${team.name}*` : null,
          owns.length === 1 ? `${BUSINESSES[owns[0].kind].emoji} Owns *${owns[0].name}* _(level ${owns[0].level})_` : null,
          owns.length > 1 ? `🏢 Owns ${owns.map((b) => `${BUSINESSES[b.kind].emoji} *${b.name}*`).join(", ")}` : null,
          u.legacy.gen > 1 ? `🏛️ Generation ${u.legacy.gen} · +${u.legacy.points}% legacy` : null,
          u.crime.heat ? `🚨 Wanted ${"⭐".repeat(u.crime.heat)}` : null,
          `🔥 Daily streak ${u.streak}`,
          `📅 Joined ${new Date(u.created).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`,
        ].filter(Boolean).map((l) => `┃ ${l}`).join("\n") + `\n╰═════════════════⊷`
      );
    },
  }),

  define({
    name: "bal",
    aliases: ["balance", "wallet"],
    desc: "Your money",
    usage: ".bal [@user]",
    run: async (E) => {
      const u = (await core.target(E))?.user || E.me;
      const c = await social.couple(E, u);
      const worth = world.netWorth(u, await world.state(E.tx), c, E.now).total;
      return (
        `💰 *${u.username}*\n\n👛 Wallet : *${money(u.wallet)}*\n🏦 Bank   : *${money(u.bank)}*` +
        (social.jointOpen(c) ? `\n💞 Joint  : ${money(c.joint)}` : "") +
        (u.loan ? `\n📄 Loan   : −${money(u.loan.owed)}` : "") +
        `\n\nTotal: *${money(u.wallet + u.bank)}*` +
        `\n💎 Net worth: ${worth < 0 ? "−" : ""}${money(Math.abs(worth))} _(with everything ${u.id === E.me.id ? "you" : "they"} own — ${E.p}networth)_`
      );
    },
  }),

  define({
    name: "certificate",
    aliases: ["cert"],
    desc: "Your marriage, business or citizenship certificate",
    usage: ".certificate [marriage|business [id]|citizen]",
    run: async (E) => {
      const { me } = E;
      const c = await social.couple(E);
      const married = c?.stage === "married";
      const kind = (E.args[0] || (married ? "marriage" : me.businesses.length ? "business" : "citizen")).toLowerCase();
      const date = (t) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
      const frame = (title, lines, no) =>
        `╔══════ ❀•°❀°•❀ ══════╗\n\n        *${title}*\n\n${lines.join("\n")}\n\n_Certificate no. ${no.split("_")[1].toUpperCase()}_\n_${S.ECONOMY_NAME}_\n\n╚══════ ❀•°❀°•❀ ══════╝`;

      if (kind === "marriage") {
        if (!married) fail("💒 You're not married (yet).");
        const partner = await social.partnerOf(E, c);
        return frame("💒 MARRIAGE CERTIFICATE", [
          "This certifies that", "", `*${me.username}*  💞  *${partner?.username || "?"}*`, "", `were married on *${date(c.married)}*`, `Love: ${social.loveBar(c)}`,
        ], c.id);
      }
      if (kind === "business") {
        const b = social.ownBusiness(E, core.parseId(E.args[1]), "certificate business <id>");
        return frame("🏢 BUSINESS LICENCE", [
          `*${b.name}*`, `${BUSINESSES[b.kind].emoji} ${BUSINESSES[b.kind].name}, level ${b.level}`, "", `Owner: *${me.username}*`, `Trading since *${date(b.at)}*`,
        ], `${me.id}-${b.id}`);
      }
      return frame("📜 CITIZENSHIP", [
        "This certifies that", "", `${me.emoji} *${me.username}*`, "", `has been a citizen since *${date(me.created)}*`, `Level ${core.level(me)} · Generation ${me.legacy.gen}`,
      ], me.id);
    },
  }),
];
