const define = require("../../economy/define");
const core = require("../../economy/core");
const world = require("../../economy/world");
const social = require("../../economy/social");
const joint = require("../../economy/joint");
const { DAY, PROPERTIES, STOCKS, MAX_SHARES } = require("../../economy/data");

const { fail, money, price, pct } = core;

const MAX_PROPS = 10;
const TRADE_FEE = 0.01;
const BOND_DAYS = 7;
const MAX_BONDS = 5;
const MAX_BOND = 250_000;
const bondRate = (now) => 0.04 * world.weatherAt(now).interest;

/** "joint 2" / "2" -> the property list it refers to, and which one. */
async function pickProperty(E, args, usage) {
  const isJoint = (args[0] || "").toLowerCase() === "joint";
  const c = isJoint ? (await joint.need(E)).c : null;
  const list = isJoint ? c.props : E.me.props;
  const i = Number(((isJoint ? args[1] : args[0]) || "").replace("#", "")) - 1;
  if (!list.length) fail(isJoint ? "❌ You two don't own any joint property." : `❌ You don't own any property. See *${E.p}properties*`);
  if (!list[i]) fail(`Which one? *${usage}*\n\n${propList(list, E.now)}`);
  return { c, list, i, prop: list[i] };
}

const propList = (list, now) =>
  list.map((p, i) =>
    `*${i + 1}.* ${social.propLabel(p)} — *${money(world.propertyValue(p, now))}*\n` +
    `     ${p.cond}% condition · rent ${money(world.rentPerDay(p))}/day · ${p.insuredUntil > now ? `🛡️ ${core.dur(p.insuredUntil - now)}` : "not insured"}`).join("\n");

function getTicker(text, E, usage) {
  const t = String(text || "").toUpperCase().replace("$", "");
  if (!STOCKS[t]) fail(`Which stock? *${usage}*\n${Object.keys(STOCKS).join(", ")} — see *${E.p}stocks*`);
  return t;
}

module.exports = [
  // ── Property ──────────────────────────────────────────────────────────
  define({
    name: "properties",
    aliases: ["property", "props"],
    desc: "The property market and what you own",
    usage: ".properties  |  .properties repair <number>",
    run: async (E) => {
      const { me } = E;
      if ((E.args[0] || "").toLowerCase() === "repair") {
        const { prop, c } = await pickProperty(E, E.args.slice(1), `${E.p}properties repair 1`);
        if (prop.cond >= 100) fail("✅ It's already in perfect condition.");
        const cost = Math.ceil(world.listPrice(prop.type, E.now) * ((100 - prop.cond) / 100) * 0.8);
        core.take(me, cost, `Repaired ${PROPERTIES[prop.type].name}`);
        prop.cond = 100;
        return `🔧 ${social.propLabel(prop)}${c ? " (joint)" : ""} is as good as new. Cost: *${money(cost)}*`;
      }
      const market = Object.entries(PROPERTIES).map(([id, p]) =>
        `${p.emoji} *${p.name}* — ${money(world.listPrice(id, E.now))}\n     _${id}_ · rent ${money(p.rent)}/day`);
      return (
        `🏘️ *Property market*\n\n${market.join("\n")}\n\n` +
        (me.props.length ? `*You own:*\n${propList(me.props, E.now)}\n\n` : "") +
        `*${E.p}buyprop <type>* · *${E.p}sellprop <number>* · *${E.p}insure <number>* · *${E.p}properties repair <number>*\n` +
        `_Rent is paid with your ${E.p}daily. Storms damage uninsured property._`
      );
    },
  }),

  define({
    name: "buyprop",
    aliases: ["buyproperty"],
    desc: "Buy a property — alone or from the joint account",
    usage: ".buyprop <type> [joint]",
    run: async (E) => {
      const { me } = E;
      const words = E.args.map((a) => a.toLowerCase());
      const isJoint = words.includes("joint");
      const text = words.filter((w) => w !== "joint").join(" ");
      const type = Object.keys(PROPERTIES).find((id) => id === text || PROPERTIES[id].name.toLowerCase() === text);
      if (!type) fail(`Which one? e.g. *${E.p}buyprop shack*\nTypes: ${Object.keys(PROPERTIES).join(", ")}`);
      const cost = world.listPrice(type, E.now);

      if (isJoint) {
        const { c } = await joint.need(E);
        if (c.props.length >= MAX_PROPS) fail(`❌ A couple can own ${MAX_PROPS} joint properties at most.`);
        return joint.request(E, { type: "buyprop", amount: cost, prop: type });
      }

      if (me.props.length >= MAX_PROPS) fail(`❌ You can own ${MAX_PROPS} properties at most.`);
      core.take(me, cost, `Bought ${PROPERTIES[type].name}`);
      me.props.push(joint.newProp(type, cost, E.now));
      core.gainXp(E, me, 60);
      if (cost >= 400_000) await core.news(E.tx, `${PROPERTIES[type].emoji} ${me.username} bought a ${PROPERTIES[type].name}!`);
      return `🔑 The ${PROPERTIES[type].emoji} *${PROPERTIES[type].name}* is yours for *${money(cost)}*!\nIt pays ${money(PROPERTIES[type].rent)} rent a day with your *${E.p}daily*.\n_Protect it from storms: ${E.p}insure ${me.props.length}_`;
    },
  }),

  define({
    name: "sellprop",
    aliases: ["sellproperty"],
    desc: "Sell a property (5% agent fee)",
    usage: ".sellprop <number>  |  .sellprop joint <number>",
    run: async (E) => {
      const { me } = E;
      const { c, list, i, prop } = await pickProperty(E, E.args, `${E.p}sellprop 1`);
      const value = Math.floor(world.propertyValue(prop, E.now) * 0.95);
      if (c) return joint.request(E, { type: "sellprop", amount: value, index: i, prop: prop.type, boughtAt: prop.at }, { always: true });
      list.splice(i, 1);
      core.give(me, value, `Sold ${PROPERTIES[prop.type].name}`, { earned: false });
      const profit = value - prop.paid;
      return `💰 Sold ${social.propLabel(prop)} for *${money(value)}* after the 5% fee.\n${profit >= 0 ? `📈 Profit: ${money(profit)}` : `📉 Loss: ${money(-profit)}`}`;
    },
  }),

  define({
    name: "insure",
    desc: "Insure a property against storms for 7 days",
    usage: ".insure <number>  |  .insure joint <number>",
    run: async (E) => {
      const { me } = E;
      const { prop } = await pickProperty(E, E.args, `${E.p}insure 1`);
      if ((prop.insuredUntil || 0) - E.now > 21 * DAY) fail("🛡️ It's already covered for more than three weeks.");
      const cost = Math.max(50, Math.round(world.propertyValue(prop, E.now) * 0.03));
      core.take(me, cost, `Insured ${PROPERTIES[prop.type].name}`);
      prop.insuredUntil = Math.max(E.now, prop.insuredUntil || 0) + 7 * DAY;
      return `🛡️ ${social.propLabel(prop)} is insured for *${core.dur(prop.insuredUntil - E.now)}*. Cost: ${money(cost)}`;
    },
  }),

  // ── Stocks ────────────────────────────────────────────────────────────
  define({
    name: "stocks",
    aliases: ["market"],
    desc: "Live prices on the fictional stock market",
    usage: ".stocks",
    guest: true,
    run: async (E) => {
      const s = await world.state(E.tx);
      const lines = Object.entries(STOCKS).map(([t, d]) => {
        const st = s.stocks[t];
        const change = st.price / st.hist[0] - 1;
        return `${change >= 0 ? "🟢" : "🔴"} *${t}* ${price(st.price)}  ${pct(change, 1)}\n     ${core.spark(st.hist.slice(-16))}  _${d.name}_`;
      });
      const w = world.weatherAt(E.now);
      return (
        `📈 *Stock market*  ${w.emoji} _${w.name}_\n\n${lines.join("\n")}\n\n` +
        `*${E.p}buystock <ticker> <shares>* · *${E.p}sellstock <ticker> <shares|all>*\n` +
        `_Changes are over the last day. Next move in ${core.dur(world.untilNext(E.now - s.stockAt, world.STOCK_MS))}. 1% fee per trade._`
      );
    },
  }),

  define({
    name: "buystock",
    desc: "Buy shares",
    usage: ".buystock <ticker> <shares|max>",
    run: async (E) => {
      const { me } = E;
      const usage = `${E.p}buystock GOON 10`;
      const t = getTicker(E.args[0], E, usage);
      const st = (await world.state(E.tx)).stocks[t];
      const holding = me.stocks[t] || { shares: 0, cost: 0 };
      const room = MAX_SHARES - holding.shares;
      if (room <= 0) fail(`❌ You already hold the ${MAX_SHARES.toLocaleString("en-US")}-share limit of ${t}.`);
      const affordable = Math.min(room, Math.floor(me.wallet / (st.price * (1 + TRADE_FEE))));
      const shares = core.parseAmount(E.args[1], affordable);
      if (shares === null) fail(`How many shares? *${usage}*`);
      if (shares < 1) fail(`❌ One share of ${t} costs ${price(st.price)} plus 1%, and you have ${money(me.wallet)}.`);
      if (shares > room) fail(`❌ You can hold ${MAX_SHARES.toLocaleString("en-US")} shares of ${t} at most — room for ${room.toLocaleString("en-US")} more.`);
      const base = Math.ceil(st.price * shares);
      const fee = Math.ceil(base * TRADE_FEE);
      core.take(me, base + fee, `Bought ${shares} ${t}`, { spent: false });
      await core.toTreasury(E.tx, fee);
      holding.shares += shares;
      holding.cost += base + fee;
      me.stocks[t] = holding;
      core.gainXp(E, me, 5);
      return `📈 Bought *${shares.toLocaleString("en-US")} ${t}* at ${price(st.price)} for *${money(base + fee)}*.\nYou hold ${holding.shares.toLocaleString("en-US")} — average ${price(holding.cost / holding.shares)}.`;
    },
  }),

  define({
    name: "sellstock",
    desc: "Sell shares",
    usage: ".sellstock <ticker> <shares|all>",
    run: async (E) => {
      const { me } = E;
      const usage = `${E.p}sellstock GOON all`;
      const t = getTicker(E.args[0], E, usage);
      const h = me.stocks[t];
      if (!h) fail(`❌ You don't own any ${t}.`);
      const shares = core.parseAmount(E.args[1], h.shares);
      if (shares === null) fail(`How many? You hold ${h.shares.toLocaleString("en-US")}. *${usage}*`);
      if (shares < 1 || shares > h.shares) fail(`❌ You only hold *${h.shares.toLocaleString("en-US")}* ${t}.`);
      const st = (await world.state(E.tx)).stocks[t];
      const gross = Math.floor(st.price * shares);
      const fee = Math.ceil(gross * TRADE_FEE);
      const cost = (h.cost / h.shares) * shares;
      core.give(me, gross - fee, `Sold ${shares} ${t}`, { earned: false });
      await core.toTreasury(E.tx, fee);
      h.shares -= shares;
      h.cost -= cost;
      if (h.shares < 1) delete me.stocks[t];
      const profit = gross - fee - cost;
      return `📉 Sold *${shares.toLocaleString("en-US")} ${t}* at ${price(st.price)} for *${money(gross - fee)}*.\n${profit >= 0 ? `🟢 Profit: ${money(profit)}` : `🔴 Loss: ${money(-profit)}`}`;
    },
  }),

  define({
    name: "portfolio",
    desc: "Your stocks and bonds",
    usage: ".portfolio",
    run: async (E) => {
      const { me } = E;
      const s = await world.state(E.tx);
      const holdings = Object.entries(me.stocks);
      if (!holdings.length && !me.bonds.length) return `📊 You haven't invested yet. Look at the *${E.p}stocks*.`;
      let value = 0;
      let cost = 0;
      const lines = holdings.map(([t, h]) => {
        const v = h.shares * s.stocks[t].price;
        value += v;
        cost += h.cost;
        return `${v >= h.cost ? "🟢" : "🔴"} *${t}* × ${h.shares.toLocaleString("en-US")} — ${money(v)} (${pct(v / h.cost - 1, 1)})`;
      });
      return (
        `📊 *${me.username}'s portfolio*\n\n` +
        (lines.length ? `${lines.join("\n")}\n\nValue: *${money(value)}* · ${value >= cost ? "Up" : "Down"} ${money(Math.abs(value - cost))}` : "_No stocks._") +
        (me.bonds.length ? `\n\n🏛️ ${me.bonds.length} bond${me.bonds.length === 1 ? "" : "s"} worth ${money(me.bonds.reduce((a, b) => a + b.amount, 0))} — *${E.p}treasury*` : "")
      );
    },
  }),

  define({
    name: "treasury",
    aliases: ["bonds"],
    desc: "Safe treasury bonds with a fixed return",
    usage: ".treasury  |  .treasury buy <amount>  |  .treasury redeem",
    run: async (E) => {
      const { me } = E;
      const sub = (E.args[0] || "").toLowerCase();
      const rate = bondRate(E.now);

      if (sub === "buy") {
        if (me.bonds.length >= MAX_BONDS) fail(`❌ You can hold ${MAX_BONDS} bonds at once.`);
        const amount = core.needAmount(E.args[1], Math.min(MAX_BOND, me.wallet), `${E.p}treasury buy 5000`, "put in one bond");
        if (amount < 1000) fail(`❌ Bonds start at ${money(1000)}.`);
        core.take(me, amount, "Treasury bond", { spent: false });
        const pays = Math.floor(amount * (1 + rate));
        me.bonds.push({ amount, pays, at: E.now, due: E.now + BOND_DAYS * DAY });
        return `🏛️ Bond bought for *${money(amount)}*.\nIn ${BOND_DAYS} days it pays *${money(pays)}* — collect with *${E.p}treasury redeem*`;
      }

      if (sub === "redeem") {
        const ready = me.bonds.filter((b) => b.due <= E.now);
        if (!ready.length) fail(me.bonds.length ? `⏳ Your next bond matures in *${core.dur(Math.min(...me.bonds.map((b) => b.due)) - E.now)}*.` : "❌ You don't hold any bonds.");
        const principal = ready.reduce((a, b) => a + b.amount, 0);
        const total = ready.reduce((a, b) => a + b.pays, 0);
        me.bonds = me.bonds.filter((b) => b.due > E.now);
        core.give(me, principal, "Bond principal", { earned: false });
        core.give(me, total - principal, "Bond interest");
        return `🏛️ ${ready.length} bond${ready.length === 1 ? "" : "s"} paid out *${money(total)}* — ${money(total - principal)} of it profit.`;
      }

      const s = await world.state(E.tx);
      const mine = me.bonds.map((b) => `• ${money(b.amount)} → *${money(b.pays)}* ${b.due <= E.now ? "✅ ready" : `in ${core.dur(b.due - E.now)}`}`);
      return (
        `🏛️ *Treasury*\n\nCommunity fund: *${money(s.treasury)}* _(every fee ends up here)_\n` +
        `Bonds today: *${(rate * 100).toFixed(1)}%* after ${BOND_DAYS} days, guaranteed\n\n` +
        (mine.length ? `*Your bonds*\n${mine.join("\n")}\n\n` : "") +
        `*${E.p}treasury buy <amount>* · *${E.p}treasury redeem*`
      );
    },
  }),
];
