const define = require("../../economy/define");
const core = require("../../economy/core");
const world = require("../../economy/world");
const pending = require("../../economy/pending");
const joint = require("../../economy/joint");
const { MIN, HOUR, DAY, ITEMS } = require("../../economy/data");

const { C, fail, money } = core;

const BLACK_LEVEL = 3;
const SELL_RATE = 0.4;
const TRADE_TTL = 3 * MIN;

const shelf = (list) =>
  list.map((x, i) => `*${i + 1}.* ${core.itemLabel(x.id)} — *${money(x.price)}*\n     _${ITEMS[x.id].desc}_`).join("\n");

/** "2", "2 3", "rose x3", "fishing rod" -> { name, qty } */
function nameAndQty(args) {
  const words = [...args];
  let qty = 1;
  if (words.length > 1 && /^x?\d{1,4}$/i.test(words[words.length - 1])) qty = Number(words.pop().replace(/x/i, ""));
  return { name: words.join(" "), qty };
}

/** Buy from whichever shelf is out right now, or by name from what's always in stock. */
async function buy(E, list, command, always = []) {
  const { me } = E;
  const { name, qty } = nameAndQty(E.args);
  if (!name) fail(`Buy what? e.g. *${E.p}${command} 2* or *${E.p}${command} ${ITEMS[list[0].id].name.toLowerCase()}*`);
  const entry = /^\d+$/.test(name) ? list[Number(name) - 1] : [...list, ...always].find((x) => x.id === core.findItem(name));
  if (!entry) fail(`❌ *${name}* isn't on the shelf right now.`);
  if (qty < 1 || qty > 20) fail("❌ You can buy 1 to 20 at a time.");
  const item = ITEMS[entry.id];
  if (["tool", "vehicle"].includes(item.kind) && (core.has(me, entry.id) || qty > 1)) fail(`❌ One ${item.name} is all you need — it never wears out.`);
  const cost = entry.price * qty;
  core.take(me, cost, `Bought ${item.name}${qty > 1 ? ` ×${qty}` : ""}`);
  core.addItem(me, entry.id, qty);
  core.quest(E, me, "buy", qty);
  return { entry, qty, cost };
}

/** One side of a trade: "500, 2 rose + diamond" -> { coins, items } */
function parseSide(text, whose) {
  const side = { coins: 0, items: {} };
  for (const raw of text.split(/[,+&]/).map((s) => s.trim()).filter(Boolean)) {
    if (/^(nothing|free)$/i.test(raw)) continue;
    if (/^(all|max|half)$/i.test(raw)) fail("❌ Use exact amounts in a trade.");
    const coins = core.parseAmount(raw);
    if (coins !== null) {
      side.coins += coins;
      continue;
    }
    const m = raw.match(/^(\d{1,4})\s*x?\s+(.+)$/i) || null;
    const n = raw.match(/^(.+?)\s+x?(\d{1,4})$/i) || null;
    const qty = Math.max(1, Number(m ? m[1] : n ? n[2] : 1));
    const id = core.findItem(m ? m[2] : n ? n[1] : raw);
    if (!id) fail(`❌ I don't know the item "${raw}" in what ${whose}.`);
    side.items[id] = (side.items[id] || 0) + qty;
  }
  return side;
}

const sideText = (side) =>
  [side.coins ? money(side.coins) : null, ...Object.entries(side.items).map(([id, n]) => core.itemLabel(id, n))]
    .filter(Boolean).join(" + ") || "nothing";

function checkSide(u, side, label) {
  if (u.wallet < side.coins) fail(`❌ ${label} have ${money(side.coins)} in the wallet.`);
  for (const [id, n] of Object.entries(side.items)) if ((u.inv[id] || 0) < n) fail(`❌ ${label} have ${core.itemLabel(id, n)}.`);
}

function moveSide(from, to, side, note) {
  if (side.coins) {
    core.take(from, side.coins, `Trade with ${to.username}`, { spent: false });
    core.give(to, side.coins, note, { earned: false });
  }
  for (const [id, n] of Object.entries(side.items)) {
    core.takeItem(from, id, n);
    core.addItem(to, id, n);
  }
}

/** A shelf that never rotates, bought from by name. */
const showroom = (name, aliases, kind, title, desc, tip) =>
  define({
    name,
    aliases,
    desc,
    usage: `.${name}`,
    guest: true,
    run: async (E) => {
      const lines = world.alwaysStocked(E.now, [kind]).map(({ id, price }) =>
        `${core.itemLabel(id)} — *${money(price)}*${E.me && core.has(E.me, id) ? " ✅" : ""}\n     _${id}_ · ${ITEMS[id].desc}`);
      return (
        `${title}\n\n${lines.join("\n")}\n\nBuy with *${E.p}buy <name>*\n_${tip(E)}_` +
        (E.me ? `\n👛 You have ${money(E.me.wallet)}` : "")
      );
    },
  });

module.exports = [
  define({
    name: "dailyshop",
    aliases: ["shop"],
    desc: "Today's shop — new stock every day",
    usage: ".dailyshop",
    guest: true,
    run: async (E) => {
      const w = world.weatherAt(E.now);
      return (
        `🛒 *Daily shop*${w.prices !== 1 ? `  ${w.emoji} _${w.name} prices_` : ""}\n\n${shelf(world.dailyShop(E.now))}\n\n` +
        `Buy with *${E.p}buydaily <number> [qty]*\n_New stock in ${core.dur(world.untilNext(E.now, DAY))}._\n\n` +
        `*Always in stock*\n🏎️ *${E.p}cars* — from scooters to supercars\n🔫 *${E.p}weapons* — for robberies, and for guarding against them\n🧰 *${E.p}supplies* — for cracking the bank in a ${E.p}heist\n` +
        `🏰 *${E.p}properties* — villas, mansions, a yacht\n_Buy any of them by name, e.g. ${E.p}buy ferrari_` +
        (E.me ? `\n👛 You have ${money(E.me.wallet)}` : "")
      );
    },
  }),

  define({
    name: "buydaily",
    aliases: ["buy"],
    desc: "Buy something from the daily shop",
    usage: ".buydaily <number|name> [qty]",
    run: async (E) => {
      const home = joint.parseProp(E.args);
      if (home.type) return joint.buyProperty(E, home);
      const { entry, qty, cost } = await buy(E, world.dailyShop(E.now), "buydaily", world.alwaysStocked(E.now));
      const item = ITEMS[entry.id];
      const how = item.kind === "gift" ? `Give it with *${E.p}gift @user ${item.name.toLowerCase()}*`
        : item.kind === "ring" ? `When you're ready: *${E.p}propose*`
        : item.desc;
      if (item.kind === "vehicle" && cost >= 400_000) await core.news(E.tx, `${item.emoji} ${E.me.username} is driving a brand new ${item.name}!`);
      return `✅ Bought ${core.itemLabel(entry.id, qty)} for *${money(cost)}*.\n_${how}_\n👛 ${money(E.me.wallet)} left`;
    },
  }),

  showroom("cars", ["vehicles", "garage"], "vehicle", "🏎️ *Showroom*", "Cars for your robberies — more seats, bigger crew",
    (E) => `Take one on a robbery with ${E.p}rob @user <car>. Any car helps in a ${E.p}heist.`),
  showroom("weapons", ["guns", "armory"], "weapon", "🔫 *Weapons*", "Weapons for robberies, and for guarding against them",
    () => "Your crew brings the best one each of them owns. Get caught and the police keep it."),
  showroom("supplies", [], "supply", "🧰 *Heist supplies*", "What your crew needs to crack the bank vault",
    (E) => `Your crew needs one of each between you. They're used up in the ${E.p}heist, win or lose.`),

  define({
    name: "blackmarket",
    aliases: ["bm"],
    desc: "Shady game items, restocked every 6 hours",
    usage: ".blackmarket",
    run: async (E) => {
      if (core.level(E.me) < BLACK_LEVEL) fail(`🕶️ "I don't know you." Come back at *level ${BLACK_LEVEL}*.`);
      return (
        `🕶️ *Black market*\n_Keep your voice down._\n\n${shelf(world.blackMarket(E.now))}\n\n` +
        `Buy with *${E.p}buyblack <number> [qty]*\n_The seller moves in ${core.dur(world.untilNext(E.now, world.BLACK_MS))}. There's a small chance it's a sting._`
      );
    },
  }),

  define({
    name: "buyblack",
    desc: "Buy something from the black market",
    usage: ".buyblack <number|name> [qty]",
    run: async (E) => {
      const { me } = E;
      if (core.level(me) < BLACK_LEVEL) fail(`🕶️ "I don't know you." Come back at *level ${BLACK_LEVEL}*.`);
      const { entry, qty, cost } = await buy(E, world.blackMarket(E.now), "buyblack");
      let sting = "";
      if (core.chance(0.08)) {
        me.crime.heat = Math.min(5, me.crime.heat + 1);
        me.crime.heatAt = E.now;
        sting = "\n🚨 *It was a sting!* You kept the goods, but gained a wanted star.";
      }
      return `🤝 ${core.itemLabel(entry.id, qty)} for *${money(cost)}*. You were never here.\n_${ITEMS[entry.id].desc}_${sting}`;
    },
  }),

  define({
    name: "items",
    aliases: ["inventory", "inv"],
    desc: "Your items — use them or sell them",
    usage: ".items  |  .items use <item>  |  .items sell <item> [qty]",
    run: async (E) => {
      const { me } = E;
      const sub = (E.args[0] || "").toLowerCase();

      if (sub === "use" || sub === "sell") {
        const { name, qty } = nameAndQty(E.args.slice(1));
        const id = core.findItem(name);
        if (!id) fail(`Which item? e.g. *${E.p}items ${sub} coffee*`);
        if (!core.has(me, id)) fail(`❌ You don't have a ${ITEMS[id].name}.`);

        if (sub === "sell") {
          if (qty < 1 || !core.takeItem(me, id, qty)) fail(`❌ You only have ${me.inv[id]} of those.`);
          const got = core.give(me, Math.floor(ITEMS[id].price * SELL_RATE) * qty, `Sold ${ITEMS[id].name}`, { earned: false });
          return `💰 Sold ${core.itemLabel(id, qty)} for *${money(got)}*.\n_An ${E.p}auction might have paid more._`;
        }

        const effects = {
          coffee: () => { me.effects.coffee = Math.max(E.now, me.effects.coffee || 0) + 30 * MIN; return `☕ Wide awake! *${E.p}work* pays 25% more for *${core.dur(me.effects.coffee - E.now)}*.`; },
          energy: () => { delete me.cd.fish; delete me.cd.hunt; delete me.cd.mine; return "⚡ Fish, hunt and mine are ready again!"; },
          clover: () => {
            if (me.effects.clover) fail("🍀 You already have a clover active.");
            me.effects.clover = true;
            return `🍀 Your next *${E.p}daily* pays double.`;
          },
          bodyguard: () => { me.effects.guard = Math.max(E.now, me.effects.guard || 0) + DAY; return `🕴️ Protected from all crime for *${core.dur(me.effects.guard - E.now)}*.`; },
          fakeid: () => {
            if (!me.crime.heat) fail("🪪 You're not wanted — save it.");
            me.crime.heat = Math.max(0, me.crime.heat - 2);
            return `🪪 New name, who's this? Wanted level: ${me.crime.heat ? "⭐".repeat(me.crime.heat) : "none"}`;
          },
        };
        if (!effects[id]) fail(`_${ITEMS[id].name}: ${ITEMS[id].desc}._\nThere's nothing to "use" here.`);
        const text = effects[id]();
        core.takeItem(me, id);
        return text;
      }

      const owned = Object.entries(me.inv).filter(([id]) => ITEMS[id]);
      if (!owned.length) return `🎒 Your bag is empty. Browse the *${E.p}dailyshop*.`;
      const active = [];
      if (me.effects.guard > E.now) active.push(`🕴️ Bodyguard — ${core.dur(me.effects.guard - E.now)} left`);
      if (me.effects.clover) active.push("🍀 Clover — next daily doubled");
      if (me.effects.coffee > E.now) active.push(`☕ Coffee — ${core.dur(me.effects.coffee - E.now)} left`);
      return (
        `🎒 *${me.username}'s items*\n\n` +
        owned.map(([id, n]) => `${core.itemLabel(id, n)}\n     _${ITEMS[id].desc}_`).join("\n") +
        (active.length ? `\n\n*Active:*\n${active.join("\n")}` : "") +
        `\n\n*${E.p}items use <item>*  ·  *${E.p}items sell <item> [qty]*  _(40% of value)_`
      );
    },
  }),

  define({
    name: "auction",
    desc: "Put an item up for auction",
    usage: ".auction <item> <starting bid> [hours]",
    run: async (E) => {
      const { me, tx } = E;
      const auctions = (await tx.get(C.WORLD, "auctions")) || {};

      if ((E.args[0] || "").toLowerCase() === "cancel") {
        const a = core.own(auctions, String(E.args[1] || "").replace("#", ""));
        if (!a || a.seller !== me.id) fail("❌ You have no auction with that number.");
        if (a.top) fail("❌ Someone already bid — it has to run its course.");
        delete auctions[a.id];
        core.addItem(me, a.item, a.qty);
        return `✅ Auction #${a.id} cancelled. ${core.itemLabel(a.item, a.qty)} is back in your bag.`;
      }

      const words = [...E.args];
      const numbers = [];
      while (words.length > 1 && numbers.length < 2 && /^\d/.test(words[words.length - 1])) numbers.unshift(words.pop());
      const id = core.findItem(words.join(" "));
      const start = core.parseAmount(numbers[0]);
      if (!id || start === null) {
        return `🔨 *Auctions*\n\n*${E.p}auction <item> <starting bid> [hours]*\ne.g. ${E.p}auction diamond 8000 12\n*${E.p}auction cancel <number>* — before anyone bids\n\n_1–48 hours (default 12). 5% fee on sales. See ${E.p}auctions_`;
      }
      const hours = numbers[1] ? Number(numbers[1]) : 12;
      if (!Number.isInteger(hours) || hours < 1 || hours > 48) fail("❌ Auctions run for 1 to 48 hours.");
      if (Object.values(auctions).filter((a) => a.seller === me.id).length >= 3) fail("❌ You already have 3 auctions running.");
      if (!core.takeItem(me, id)) fail(`❌ You don't have a ${ITEMS[id].name}.`);

      const a = { id: await world.nextId(tx), seller: me.id, item: id, qty: 1, start, top: null, ends: E.now + hours * HOUR, chat: E.ctx.chat };
      auctions[a.id] = a;
      tx.set(C.WORLD, "auctions", auctions);
      return (
        `🔨 *Auction #${a.id}*\n\n${E.at(me)} is selling ${core.itemLabel(id)}\n` +
        `Starting bid: *${money(start)}*\nEnds in: *${core.dur(hours * HOUR)}*\n\nBid with *${E.p}bid ${a.id} ${start}*`
      );
    },
  }),

  define({
    name: "bid",
    desc: "Bid on an auction",
    usage: ".bid <auction number> <amount>",
    run: async (E) => {
      const { me, tx } = E;
      const auctions = (await tx.get(C.WORLD, "auctions")) || {};
      const a = core.own(auctions, String(E.args[0] || "").replace("#", ""));
      if (!a) fail(`Which auction? *${E.p}bid <number> <amount>*\nSee *${E.p}auctions*`);
      if (a.seller === me.id) fail("❌ You can't bid on your own auction.");
      if (a.top?.by === me.id) fail("✅ You're already the highest bidder.");
      const min = a.top ? Math.max(a.top.amount + 1, Math.ceil(a.top.amount * 1.05)) : a.start;
      const amount = core.needAmount(E.args[1] || String(min), me.wallet, `${E.p}bid ${a.id} ${min}`, "bid");
      if (amount < min) fail(`❌ The next bid has to be at least *${money(min)}*.`);

      core.take(me, amount, `Bid on auction #${a.id}`, { spent: false });
      let outbid = "";
      const previous = a.top && (await tx.get(C.USERS, a.top.by));
      if (previous) {
        core.give(previous, a.top.amount, `Outbid on auction #${a.id}`, { earned: false });
        outbid = `\n${E.at(previous)}, you've been outbid — your ${money(a.top.amount)} is back.`;
      }
      a.top = { by: me.id, amount };
      // A last-second bid buys everyone else a fair chance to answer it.
      const extended = a.ends - E.now < 2 * MIN;
      if (extended) a.ends = E.now + 2 * MIN;
      return (
        `🔨 ${E.at(me)} bids *${money(amount)}* on ${core.itemLabel(a.item, a.qty)} (#${a.id})!${outbid}\n` +
        `⏳ ${core.dur(a.ends - E.now)} left${extended ? " _(extended)_" : ""}`
      );
    },
  }),

  define({
    name: "auctions",
    desc: "Auctions running right now",
    usage: ".auctions",
    guest: true,
    run: async (E) => {
      const list = Object.values((await E.tx.get(C.WORLD, "auctions")) || {}).sort((a, b) => a.ends - b.ends);
      if (!list.length) return `🔨 No auctions right now. Start one with *${E.p}auction <item> <bid>*`;
      const lines = [];
      for (const a of list.slice(0, 15)) {
        const seller = await E.tx.get(C.USERS, a.seller);
        lines.push(
          `*#${a.id}* ${core.itemLabel(a.item, a.qty)} — ${a.top ? `top bid *${money(a.top.amount)}*` : `starts at *${money(a.start)}*`}\n` +
          `     by ${seller?.username || "?"} · ${core.dur(a.ends - E.now)} left`);
      }
      return `🔨 *Auctions* (${list.length})\n\n${lines.join("\n")}\n\nBid with *${E.p}bid <number> <amount>*`;
    },
  }),

  define({
    name: "trade",
    desc: "Swap items and coins with another player",
    usage: ".trade @user <yours> for <theirs>",
    run: async (E) => {
      const { me, tx } = E;
      const sub = (E.args[0] || "").toLowerCase();

      if (["accept", "decline", "deny"].includes(sub)) {
        const offer = pending.peek("trade", me.id);
        if (!offer) fail("❌ You have no trade offer waiting.");
        const from = await tx.get(C.USERS, offer.from);
        if (!from) fail("❌ That player is gone.");
        if (sub !== "accept") {
          pending.drop("trade", me.id);
          return `🚫 ${E.at(me)} turned down ${E.at(from)}'s trade.`;
        }
        checkSide(from, offer.give, `${from.username} doesn't`);
        checkSide(me, offer.want, "You don't");
        moveSide(from, me, offer.give, `Trade with ${from.username}`);
        moveSide(me, from, offer.want, `Trade with ${me.username}`);
        pending.drop("trade", me.id);
        return `🤝 *Trade done!*\n${E.at(me)} got ${sideText(offer.give)}\n${E.at(from)} got ${sideText(offer.want)}`;
      }

      const usage = `${E.p}trade @user 500, rose for diamond`;
      const { user, rest } = await core.needOther(E, usage);
      const sides = rest.join(" ").split(/\s+for\s+/i);
      if (sides.length !== 2) fail(`Say what you give *for* what you want:\n*${usage}*`);
      const give = parseSide(sides[0], "you're giving");
      const want = parseSide(sides[1], "you want");
      if (sideText(give) === "nothing" && sideText(want) === "nothing") fail("❌ That's a trade of nothing for nothing.");
      checkSide(me, give, "You don't");
      checkSide(user, want, `${user.username} doesn't`);
      pending.put("trade", user.id, { from: me.id, give, want }, TRADE_TTL);
      return (
        `🤝 *Trade offer for ${E.at(user)}*\n\n${E.at(me)} gives: *${sideText(give)}*\nand wants: *${sideText(want)}*\n\n` +
        `*${E.p}trade accept* or *${E.p}trade decline* _(3 minutes)_`
      );
    },
  }),
];
