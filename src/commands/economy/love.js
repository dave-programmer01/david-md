const define = require("../../economy/define");
const core = require("../../economy/core");
const social = require("../../economy/social");
const pending = require("../../economy/pending");
const { childName } = require("../../economy/family");
const { MIN, ITEMS, TRIPS, BUSINESSES } = require("../../economy/data");

const { C, fail, money } = core;

const ASK_TTL = 3 * MIN;
const DATE_COST = 500;
const WEDDING_COST = 20_000;
const CHILD_COST = 5_000;
const LOVE_FOR = { engage: 25, propose: 50, marry: 70 };

/** Park a question for another player to answer with .accept or .deny. */
function ask(E, user, data, text) {
  const waiting = pending.peek("request", user.id);
  if (waiting && waiting.from !== E.me.id) fail(`⏳ ${user.username} has another request to answer first. Try again in a minute.`);
  pending.put("request", user.id, { ...data, from: E.me.id }, ASK_TTL);
  return `${text}\n\n*${E.p}accept* or *${E.p}deny* _(3 minutes)_`;
}

function needLove(c, stage) {
  if (c.love < LOVE_FOR[stage]) {
    fail(`💗 You need *${LOVE_FOR[stage]}* love for this, and you're at *${c.love}*.\n${social.loveBar(c)}\n_Dates, gifts and trips all help._`);
  }
}

function newCouple(E, a, b) {
  const id = core.newId("c");
  return E.tx.set(C.COUPLES, id, {
    id, a: a.id, b: b.id, stage: "dating", love: 10, at: E.now, stageAt: E.now, married: 0,
    dates: 1, trips: 0, cd: { date: E.now }, touched: E.now, decayed: 0, stormAt: E.now,
    joint: 0, limit: 5000, used: null, ledger: [], props: [], pending: null, children: [],
  });
}

const setStage = (E, c, stage) => {
  c.stage = stage;
  c.stageAt = E.now;
};

/** Both sides must still be exactly where they were when the question was asked. */
async function sameCouple(E, from, stage) {
  const c = await social.couple(E);
  if (!c || social.partnerId(c, E.me) !== from.id || c.stage !== stage) fail("❌ Things have changed since that was asked.");
  return c;
}

const ACCEPT = {
  async date(E, from) {
    const { me } = E;
    const mine = await social.couple(E);
    const theirs = await social.couple(E, from);
    if ((mine || theirs) && mine?.id !== theirs?.id) fail("💔 One of you is already seeing someone else.");
    if (from.wallet < DATE_COST) fail(`😬 ${from.username} can't cover the ${money(DATE_COST)} for the date.`);
    if (mine) core.cooldown(mine, "date", social.COUPLE_CD, "You two just had a date");
    core.take(from, DATE_COST, `Date with ${me.username}`);
    if (!mine) {
      const c = newCouple(E, from, me);
      from.coupleId = c.id;
      me.coupleId = c.id;
      await core.news(E.tx, `🌱 ${from.username} and ${me.username} went on a first date.`);
      return `🌹 ${E.at(from)} and ${E.at(me)} went on their *first date*!\n\n${social.loveBar(c)}\nKeep it going: *${E.p}love*, *${E.p}gift*, *${E.p}trip*. At ${LOVE_FOR.engage} love you can make it official.`;
    }
    const gained = social.addLove(E, mine, core.rand(6, 10));
    mine.dates += 1;
    return `🍝 ${E.at(from)} and ${E.at(me)} had a lovely date! *+${gained}* love\n${social.loveBar(mine)}`;
  },

  async makelove(E, from) {
    const c = await social.couple(E);
    if (!c || social.partnerId(c, E.me) !== from.id) fail("❌ Things have changed since that was asked.");
    core.cooldown(c, "makelove", social.COUPLE_CD, "You two need to catch your breath");
    const gained = social.addLove(E, c, core.rand(8, 12));
    const line = core.pick([
      "closed the door and turned off the lights", "put on some slow music and lit the candles",
      "hung up the \"do not disturb\" sign", "turned their phones off for the night",
    ]);
    return `🌙 ${E.at(from)} and ${E.at(E.me)} ${line}… _The rest is private._ 😌\n*+${gained}* love\n${social.loveBar(c)}`;
  },

  async engage(E, from) {
    const c = await sameCouple(E, from, "dating");
    setStage(E, c, "couple");
    social.addLove(E, c, 5);
    await core.news(E.tx, `💑 ${from.username} and ${E.me.username} made it official.`);
    return `💑 It's official! ${E.at(from)} and ${E.at(E.me)} are a couple.\nNext: a ring, then *${E.p}propose*.`;
  },

  async propose(E, from) {
    const c = await sameCouple(E, from, "couple");
    if (!core.takeItem(from, "ring")) fail(`💍 ${from.username} seems to have lost the ring!`);
    setStage(E, c, "engaged");
    social.addLove(E, c, 10);
    await core.news(E.tx, `💍 ${from.username} and ${E.me.username} are engaged!`);
    return `💍 *They said YES!* ${E.at(from)} and ${E.at(E.me)} are engaged!\n\nYour joint account is open: *${E.p}jointbalance*\nThe wedding costs ${money(WEDDING_COST)} — *${E.p}marry* when you're ready.`;
  },

  async marry(E, from) {
    const c = await sameCouple(E, from, "engaged");
    const fromJoint = Math.min(c.joint, WEDDING_COST);
    const rest = WEDDING_COST - fromJoint;
    if (from.wallet < rest) fail(`😬 The wedding costs ${money(WEDDING_COST)}: the joint account has ${money(c.joint)}, and ${from.username} can't cover the rest.`);
    c.joint -= fromJoint;
    if (fromJoint) social.jointLog(c, -fromJoint, "Wedding");
    if (rest) core.take(from, rest, "Wedding");
    setStage(E, c, "married");
    c.married = E.now;
    social.addLove(E, c, 15);
    core.gainXp(E, E.me, 100);
    core.gainXp(E, from, 100);
    await core.news(E.tx, `💒 ${from.username} and ${E.me.username} got married! 🎉`);
    return `💒 *Just married!* 🎉🎊\n\n${E.at(from)} 💞 ${E.at(E.me)}\n\nGet your *${E.p}certificate*. Fancy starting a family? *${E.p}havechild*`;
  },

  async child(E, from, req) {
    const c = await sameCouple(E, from, "married");
    if (c.children.length >= 8) fail("👶 Eight children is plenty!");
    if (from.wallet < CHILD_COST) fail(`😬 ${from.username} can't cover the ${money(CHILD_COST)}.`);
    core.cooldown(c, "child", social.COUPLE_CD, "Your family just grew");
    core.take(from, CHILD_COST, `Welcoming ${req.name}`);
    c.children.push({ name: req.name, born: E.now });
    social.addLove(E, c, 8);
    await core.news(E.tx, `👶 ${from.username} and ${E.me.username} welcomed baby *${req.name}*.`);
    return `👶 Welcome to the world, *${req.name}*!\n${E.at(from)} and ${E.at(E.me)}, your *${E.p}daily* rewards just went up 5%.`;
  },

  async job(E, from, req) {
    const { me } = E;
    const biz = from.business;
    if (!biz) fail("❌ That business has closed.");
    if (me.employer) fail(`❌ You already work at someone's business. *${E.p}business quit* first.`);
    if (biz.staff.length >= BUSINESSES[biz.kind].staff) fail("❌ That position has been filled.");
    biz.staff.push({ name: me.username, userId: me.id, wage: req.wage, at: E.now });
    me.employer = from.id;
    return `👔 ${E.at(me)} now works at *${biz.name}* for ${money(req.wage)}/h. Welcome aboard, says ${E.at(from)}!`;
  },
};

module.exports = [
  define({
    name: "date",
    desc: "Ask someone out, or take your partner on a date",
    usage: ".date @user",
    run: async (E) => {
      const { me } = E;
      const c = await social.couple(E);
      const found = await core.target(E);
      let user = found?.user;
      if (c) {
        const partner = await social.partnerOf(E, c);
        if (user && user.id !== partner?.id) fail(`😳 You're with ${partner?.username || "someone"}! *${E.p}divorce* ends it, if that's what you want.`);
        user = partner;
        const left = (c.cd.date || 0) + social.COUPLE_CD - E.now;
        if (left > 0) fail(`⏳ You two just had a date — next one in *${core.dur(left)}*.`);
      }
      if (!user) fail(`Who's the lucky one? *${E.p}date @user*`);
      if (user.id === me.id) fail("🪞 Self-love is important, but you need someone else for this.");
      if (!c && (await social.couple(E, user))) fail(`💔 ${user.username} is already taken.`);
      if (me.wallet < DATE_COST) fail(`❌ A date costs *${money(DATE_COST)}*, and you have ${money(me.wallet)} on you.`);
      return ask(E, user, { type: "date" }, `🌹 ${E.at(user)}, ${E.at(me)} is asking you on a date! ${c ? "🥰" : "👀"}`);
    },
  }),

  define({
    name: "accept",
    aliases: ["yes"],
    desc: "Say yes to a date, proposal or job offer",
    usage: ".accept",
    run: async (E) => {
      const req = pending.peek("request", E.me.id);
      if (!req) fail(`🤷 Nobody has asked you anything.\n_Trades: ${E.p}trade accept · Teams: ${E.p}teamup accept · Joint money: ${E.p}approve_`);
      const from = await E.tx.get(C.USERS, req.from);
      if (!from) fail("❌ They've left the economy.");
      const text = await ACCEPT[req.type](E, from, req);
      pending.drop("request", E.me.id);
      return text;
    },
  }),

  define({
    name: "love",
    desc: "Send some love to your partner",
    usage: ".love",
    run: async (E) => {
      const { c, partner } = await social.needCouple(E);
      core.cooldown(E.me, "love", social.COUPLE_CD, "Your partner knows you love them");
      const gained = social.addLove(E, c, core.rand(3, 6));
      const line = core.pick([
        "sent a good-morning text", "left a sweet note", "made breakfast in bed", "wrote a tiny poem",
        "shared the last slice of pizza", "made them a playlist", "gave the world's best hug",
      ]);
      return `💞 ${E.at(E.me)} ${line} for ${E.at(partner)}. *+${gained}* love\n${social.loveBar(c)}`;
    },
  }),

  define({
    name: "kiss",
    desc: "Kiss your partner",
    usage: ".kiss",
    run: async (E) => {
      const { c, partner } = await social.needCouple(E);
      core.cooldown(E.me, "kiss", social.COUPLE_CD, "Save some for later");
      const gained = social.addLove(E, c, core.rand(3, 6));
      const [before, after] = core.pick([
        ["kissed", "on the forehead"], ["stole a kiss from", "when nobody was looking"], ["kissed", "in the rain"],
        ["gave", "a long goodbye kiss"], ["blew", "a kiss from across the room"], ["kissed", "like it was the end of the movie"],
      ]);
      return `💋 ${E.at(E.me)} ${before} ${E.at(partner)} ${after}. *+${gained}* love\n${social.loveBar(c)}`;
    },
  }),

  define({
    name: "makelove",
    desc: "Ask your partner for a night in together",
    usage: ".makelove",
    run: async (E) => {
      const { c, partner } = await social.needCouple(E);
      const left = (c.cd.makelove || 0) + social.COUPLE_CD - E.now;
      if (left > 0) fail(`⏳ You two need to catch your breath — try again in *${core.dur(left)}*.`);
      return ask(E, partner, { type: "makelove" }, `🕯️ ${E.at(partner)}, ${E.at(E.me)} is dimming the lights and hoping for a night in with you…`);
    },
  }),

  define({
    name: "gift",
    desc: "Give someone an item or coins",
    usage: ".gift @user <item|amount>",
    run: async (E) => {
      const { me } = E;
      const usage = `${E.p}gift @user rose`;
      const c = await social.couple(E);
      const partner = c && (await social.partnerOf(E, c));

      // Without a mention, ".gift rose" means your partner; ".gift ada rose"
      // means ada. An item name wins over a username that happens to match.
      const words = E.args.filter((a) => !a.startsWith("@"));
      let found = await core.target(E, { bare: false });
      if (!found) {
        const isThing = core.findItem(words.join(" ")) || core.parseAmount(words[0], me.wallet) !== null;
        found = isThing && partner ? { user: partner, rest: words } : await core.needTarget(E, usage);
      }
      const { user, rest } = found;
      if (user.id === me.id) fail("🎁 Treat yourself, sure — but gifts are for other people.");
      const text = rest.join(" ");
      const isPartner = partner?.id === user.id;

      const amount = core.parseAmount(text, me.wallet);
      if (amount !== null) {
        const n = core.needAmount(text, me.wallet, usage, "give");
        const fee = Math.max(1, Math.ceil(n * 0.02));
        if (n <= fee) fail("❌ That's too small to send.");
        core.take(me, n, `Gift to ${user.username}`, { spent: false });
        core.give(user, n - fee, `Gift from ${me.username}`, { earned: false });
        await core.toTreasury(E.tx, fee);
        const gained = isPartner && n >= 1000 ? social.addLove(E, c, Math.min(10, Math.floor(n / 1000))) : 0;
        return `🎁 ${E.at(me)} gave ${E.at(user)} *${money(n - fee)}*!` + (gained ? ` *+${gained}* love` : "");
      }

      const id = core.findItem(text);
      if (!id) fail(`What's the gift? e.g. *${usage}*`);
      if (!core.takeItem(me, id)) fail(`❌ You don't have a ${ITEMS[id].name}. Check the *${E.p}dailyshop*.`);
      core.addItem(user, id);
      const gained = isPartner && ITEMS[id].love ? social.addLove(E, c, ITEMS[id].love) : 0;
      return `🎁 ${E.at(me)} gave ${E.at(user)} a ${core.itemLabel(id)}!` + (gained ? `\n💗 *+${gained}* love\n${social.loveBar(c)}` : "");
    },
  }),

  define({
    name: "trip",
    desc: "Take your partner on a trip",
    usage: ".trip <destination>",
    run: async (E) => {
      const dest = core.own(TRIPS, (E.args[0] || "").toLowerCase());
      if (!dest) {
        return (
          `🧳 *Where to?*\n\n` +
          Object.entries(TRIPS).map(([id, t]) => `${t.emoji} *${t.name}* — ${money(t.cost)} · +${t.love} love\n     _${E.p}trip ${id}_`).join("\n") +
          `\n\n_One trip every ${core.dur(social.COUPLE_CD)}._`
        );
      }
      const { c, partner } = await social.needCouple(E);
      core.cooldown(c, "trip", social.COUPLE_CD, "You two just got back from a trip");
      core.take(E.me, dest.cost, dest.name);
      const gained = social.addLove(E, c, dest.love);
      c.trips += 1;
      core.gainXp(E, E.me, 25);
      return `${dest.emoji} ${E.at(E.me)} took ${E.at(partner)} on a *${dest.name}*!\n💗 *+${gained}* love\n${social.loveBar(c)}`;
    },
  }),

  define({
    name: "engage",
    desc: `Make it official (needs ${LOVE_FOR.engage} love)`,
    usage: ".engage",
    run: async (E) => {
      const { c, partner } = await social.needCouple(E, ["dating"]);
      needLove(c, "engage");
      return ask(E, partner, { type: "engage" }, `💑 ${E.at(partner)}, ${E.at(E.me)} wants to make things official!`);
    },
  }),

  define({
    name: "propose",
    desc: `Propose with a ring (needs ${LOVE_FOR.propose} love)`,
    usage: ".propose",
    run: async (E) => {
      const { c, partner } = await social.needCouple(E, ["couple"]);
      needLove(c, "propose");
      if (!core.has(E.me, "ring")) fail(`💍 You need a ring first — it's always in the *${E.p}dailyshop*.`);
      return ask(E, partner, { type: "propose" }, `💍 ${E.at(E.me)} gets down on one knee…\n\n${E.at(partner)}, *will you marry me?*`);
    },
  }),

  define({
    name: "marry",
    aliases: ["wedding"],
    desc: `Hold the wedding (needs ${LOVE_FOR.marry} love)`,
    usage: ".marry",
    run: async (E) => {
      const { c, partner } = await social.needCouple(E, ["engaged"]);
      needLove(c, "marry");
      if (c.joint + E.me.wallet < WEDDING_COST) fail(`💒 The wedding costs *${money(WEDDING_COST)}*. It comes out of the joint account first, then your wallet.`);
      return ask(E, partner, { type: "marry" }, `💒 The guests are seated…\n\n${E.at(partner)}, do you take ${E.at(E.me)}?`);
    },
  }),

  define({
    name: "relationship",
    aliases: ["rel"],
    desc: "Your relationship, or someone else's",
    usage: ".relationship [@user]",
    run: async (E) => {
      const found = await core.target(E);
      const u = found?.user || E.me;
      const c = await social.couple(E, u);
      if (!c) return u.id === E.me.id ? `💔 You're single. Try *${E.p}date @user*` : `💔 *${u.username}* is single.`;
      const partner = await social.partnerOf(E, c, u);
      const st = social.STAGES[c.stage];
      const next = { dating: `*${E.p}engage* at ${LOVE_FOR.engage} love`, couple: `*${E.p}propose* at ${LOVE_FOR.propose} love`, engaged: `*${E.p}marry* at ${LOVE_FOR.marry} love` }[c.stage];
      return (
        `${st.emoji} *${u.username}* & *${partner?.username || "?"}*\n_${st.label} for ${core.dur(E.now - c.stageAt)}_\n\n` +
        `💗 ${social.loveBar(c)}\n📅 Together : ${core.dur(E.now - c.at)}\n🍝 Dates    : ${c.dates}\n🧳 Trips    : ${c.trips}\n👶 Children : ${c.children.length}` +
        (u.id === E.me.id && next ? `\n\nNext step: ${next}` : "")
      );
    },
  }),

  define({
    name: "divorce",
    aliases: ["breakup"],
    desc: "End your relationship",
    usage: ".divorce",
    run: async (E) => {
      const { c, partner } = await social.needCouple(E);
      const married = c.stage === "married";
      if ((E.args[0] || "").toLowerCase() !== "confirm") {
        const shared = c.joint > 0 || c.props.length > 0;
        return (
          `💔 End things with *${partner.username}*?` +
          (shared ? `\n\nJoint property is sold and everything is split in half${married ? ", after a 10% legal fee" : ""}.` : "") +
          `\n\nSure? *${E.p}divorce confirm*`
        );
      }
      const { share } = await social.dissolve(E, c);
      if (married) await core.news(E.tx, `💔 ${E.me.username} and ${partner.username} got divorced.`);
      return `💔 ${E.at(E.me)} and ${E.at(partner)} have ${married ? "divorced" : "broken up"}.` + (share ? `\nYou each received *${money(share)}*.` : "");
    },
  }),

  // Asking for a child lives here because the answer comes through .accept.
  define({
    name: "havechild",
    aliases: ["baby"],
    desc: "Start a family together (married, with a home)",
    usage: ".havechild [name]",
    run: async (E) => {
      const { c, partner } = await social.needCouple(E, ["married"]);
      if (!social.hasHome(E.me, c) && !partner.props.length) fail(`🏠 You need a home first. See *${E.p}properties*`);
      if (c.children.length >= 8) fail("👶 Eight children is plenty!");
      const left = (c.cd.child || 0) + social.COUPLE_CD - E.now;
      if (left > 0) fail(`⏳ Your family just grew. Try again in *${core.dur(left)}*.`);
      if (E.me.wallet < CHILD_COST) fail(`❌ You'll need *${money(CHILD_COST)}* in your wallet for everything a baby needs.`);
      const name = childName(E.args.join(" "), [...c.children, ...E.me.children]);
      return ask(E, partner, { type: "child", name }, `👶 ${E.at(partner)}, ${E.at(E.me)} would love to raise a child with you. The name: *${name}*`);
    },
  }),
];
