/**
 * Static catalogue for the economy: every item, property, business kind,
 * stock, team project and trip. Prices here are the base; the world layer
 * (src/economy/world.js) applies the day's market swing and the weather.
 */

const CURRENCY = "₲";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// kind: tool | consumable | gift | ring | collectible | black | vehicle | weapon | supply
const ITEMS = {
  // Tools — owning one is enough, they never wear out.
  rod: { name: "Fishing Rod", emoji: "🎣", price: 2500, kind: "tool", desc: "+50% from .fish and better rare catches" },
  bow: { name: "Hunting Bow", emoji: "🏹", price: 2500, kind: "tool", desc: "+50% from .hunt and better rare finds" },
  pickaxe: { name: "Pickaxe", emoji: "⛏️", price: 3000, kind: "tool", desc: "+50% from .mine and better rare finds" },
  laptop: { name: "Laptop", emoji: "💻", price: 6000, kind: "tool", desc: "+25% from .work" },

  // Consumables — `.items use <name>`, or used up automatically.
  coffee: { name: "Coffee", emoji: "☕", price: 400, kind: "consumable", desc: "Use it for +25% from .work for 30 minutes" },
  energy: { name: "Energy Drink", emoji: "⚡", price: 900, kind: "consumable", desc: "Use it to reset fish, hunt and mine cooldowns" },
  clover: { name: "Lucky Clover", emoji: "🍀", price: 1500, kind: "consumable", desc: "Use it to double your next .daily" },
  padlock: { name: "Padlock", emoji: "🔒", price: 2000, kind: "consumable", desc: "Blocks the next steal or mug on you (automatic)" },
  bodyguard: { name: "Bodyguard", emoji: "🕴️", price: 8000, kind: "consumable", desc: "Use it for 24h of protection from all crime" },

  // Gifts — `.gift @partner <item>` raises the love meter.
  rose: { name: "Rose", emoji: "🌹", price: 300, kind: "gift", love: 3, desc: "A classic. +3 love" },
  chocolate: { name: "Chocolates", emoji: "🍫", price: 600, kind: "gift", love: 5, desc: "+5 love" },
  teddy: { name: "Teddy Bear", emoji: "🧸", price: 1200, kind: "gift", love: 8, desc: "+8 love" },
  perfume: { name: "Perfume", emoji: "🌸", price: 3000, kind: "gift", love: 14, desc: "+14 love" },
  necklace: { name: "Necklace", emoji: "📿", price: 9000, kind: "gift", love: 25, desc: "+25 love" },
  ring: { name: "Engagement Ring", emoji: "💍", price: 15000, kind: "ring", desc: "Needed to .propose" },

  // Collectibles — only from fish/hunt/mine. Sell them or put them up for auction.
  pearl: { name: "Pearl", emoji: "🦪", price: 4000, kind: "collectible", desc: "Found while fishing" },
  goldfish: { name: "Golden Fish", emoji: "🐠", price: 7000, kind: "collectible", desc: "A very lucky catch" },
  pelt: { name: "Silver Fox Pelt", emoji: "🦊", price: 3500, kind: "collectible", desc: "Found while hunting" },
  antler: { name: "Royal Antlers", emoji: "🦌", price: 6000, kind: "collectible", desc: "A rare hunting trophy" },
  diamond: { name: "Diamond", emoji: "💎", price: 12000, kind: "collectible", desc: "Found while mining" },
  fossil: { name: "Fossil", emoji: "🦴", price: 5000, kind: "collectible", desc: "Dug up while mining" },

  // Black market — game crime props.
  lockpick: { name: "Lockpick", emoji: "🗝️", price: 3000, kind: "black", desc: "+20% success on your next .steal (automatic)" },
  mask: { name: "Ski Mask", emoji: "🥷", price: 4500, kind: "black", desc: "+20% success on your next .mug (automatic)" },
  dirt: { name: "Dirt File", emoji: "🗂️", price: 6000, kind: "black", desc: "Required for .blackmail (used up)" },
  fakeid: { name: "Fake ID", emoji: "🪪", price: 5000, kind: "black", desc: "Use it to drop your wanted level by 2 stars" },
  lawyer: { name: "Lawyer's Card", emoji: "⚖️", price: 7000, kind: "black", desc: "Swings your next court case your way (automatic)" },
  burner: { name: "Burner Phone", emoji: "📱", price: 2500, kind: "black", desc: "Halves the heat from your next crime (automatic)" },

  // Vehicles — always in stock. `seats` is how many people fit in a .rob crew,
  // driver included; `speed` is added to the chance of getting away with it.
  scooter: { name: "Scooter", emoji: "🛵", price: 6000, kind: "vehicle", seats: 2, speed: 0.02 },
  sedan: { name: "Family Sedan", emoji: "🚗", price: 40000, kind: "vehicle", seats: 4, speed: 0.03 },
  van: { name: "Getaway Van", emoji: "🚐", price: 110000, kind: "vehicle", seats: 7, speed: 0 },
  suv: { name: "Armoured SUV", emoji: "🚙", price: 250000, kind: "vehicle", seats: 6, speed: 0.08 },
  ferrari: { name: "Ferrari", emoji: "🏎️", price: 600000, kind: "vehicle", seats: 2, speed: 0.18 },
  lambo: { name: "Lamborghini", emoji: "🏎️", price: 900000, kind: "vehicle", seats: 2, speed: 0.22 },
  bugatti: { name: "Bugatti", emoji: "🏎️", price: 3000000, kind: "vehicle", seats: 2, speed: 0.28 },

  // Weapons — always in stock. `power` is added to a crew's chance in a .rob,
  // and anything that isn't used up also protects its owner from one.
  pistol: { name: "Pistol", emoji: "🔫", price: 8000, kind: "weapon", power: 0.03 },
  shotgun: { name: "Shotgun", emoji: "💥", price: 25000, kind: "weapon", power: 0.05 },
  rifle: { name: "Rifle", emoji: "🎯", price: 60000, kind: "weapon", power: 0.08 },
  grenade: { name: "Grenade", emoji: "💣", price: 15000, kind: "weapon", power: 0.12, once: true },

  // Heist supplies — always in stock. A crew needs one of each between them,
  // and `boost` is added to their chance of cracking the vault.
  radio: { name: "Walkie-Talkies", emoji: "📻", price: 3000, kind: "supply", boost: 0.02 },
  blueprints: { name: "Blueprints", emoji: "🗺️", price: 5000, kind: "supply", boost: 0.03 },
  drill: { name: "Power Drill", emoji: "🛠️", price: 8000, kind: "supply", boost: 0.04 },
  hackkit: { name: "Hacking Kit", emoji: "📟", price: 12000, kind: "supply", boost: 0.05 },
  thermite: { name: "Thermite", emoji: "🧨", price: 15000, kind: "supply", boost: 0.06 },
};

const points = (n) => `${Math.round(n * 100)}%`;
for (const item of Object.values(ITEMS)) {
  if (item.kind === "vehicle") item.desc = `Seats ${item.seats} in a .rob${item.speed ? `, +${points(item.speed)} success` : ""}`;
  if (item.kind === "weapon") item.desc = `+${points(item.power)} success in a .rob${item.once ? " (used up)" : `, and −${points(item.power)} for anyone robbing you`}`;
  if (item.kind === "supply") item.desc = `+${points(item.boost)} success in a .heist (used up)`;
}

const SHOP_POOL = ["rod", "bow", "pickaxe", "laptop", "coffee", "energy", "clover", "padlock", "bodyguard", "rose", "chocolate", "teddy", "perfume", "necklace"];
const BLACK_POOL = ["lockpick", "mask", "dirt", "fakeid", "lawyer", "burner"];

// rent is per day, paid out with .daily
const PROPERTIES = {
  shack: { name: "Beach Shack", emoji: "🛖", price: 15000, rent: 250 },
  apartment: { name: "City Apartment", emoji: "🏢", price: 45000, rent: 700 },
  house: { name: "Family House", emoji: "🏡", price: 120000, rent: 1800 },
  villa: { name: "Hillside Villa", emoji: "🏰", price: 400000, rent: 5600 },
  beachvilla: { name: "Beachfront Villa", emoji: "🏖️", price: 700000, rent: 9500 },
  penthouse: { name: "Sky Penthouse", emoji: "🌆", price: 1000000, rent: 13000 },
  mansion: { name: "Grand Mansion", emoji: "🏛️", price: 2000000, rent: 25500 },
  yacht: { name: "Luxury Yacht", emoji: "🛥️", price: 3000000, rent: 37000 },
  island: { name: "Private Island", emoji: "🏝️", price: 5000000, rent: 60000 },
};

// income and wage are per hour
const BUSINESSES = {
  lemonade: { name: "Lemonade Stand", emoji: "🍋", cost: 5000, income: 60, wage: 6, staff: 2 },
  foodtruck: { name: "Food Truck", emoji: "🚚", cost: 25000, income: 260, wage: 26, staff: 4 },
  cafe: { name: "Café", emoji: "☕", cost: 80000, income: 750, wage: 75, staff: 6 },
  gym: { name: "Gym", emoji: "🏋️", cost: 200000, income: 1700, wage: 170, staff: 8 },
  studio: { name: "Tech Studio", emoji: "💻", cost: 600000, income: 4500, wage: 450, staff: 10 },
  factory: { name: "Factory", emoji: "🏭", cost: 2000000, income: 13000, wage: 1300, staff: 15 },
};

// Teams for .sporty, with how strong they are. The bot plays the matches itself.
const SPORTS = {
  football: {
    name: "Football", emoji: "⚽",
    teams: {
      "Real Madrid": 91, "Man City": 90, Liverpool: 89, Arsenal: 89, Barcelona: 89, "Bayern Munich": 88, PSG: 88, "Inter Milan": 86,
      Chelsea: 85, "Atletico Madrid": 85, Napoli: 83, Dortmund: 82, Juventus: 82, Newcastle: 82, "AC Milan": 81, "Man United": 81,
      Tottenham: 80, "Aston Villa": 80, Galatasaray: 76, Ajax: 74,
    },
  },
  basketball: {
    name: "Basketball", emoji: "🏀",
    teams: {
      Thunder: 91, Celtics: 89, Nuggets: 89, Cavaliers: 87, Knicks: 86, Timberwolves: 86, Lakers: 85, Warriors: 85, Rockets: 84, Clippers: 83,
      Bucks: 83, Mavericks: 82, Magic: 82, Heat: 80, "76ers": 80, Grizzlies: 79, Suns: 79, Bulls: 76, Raptors: 75, Nets: 72,
    },
  },
};
const NICKNAMES = {
  manutd: "Man United", manchesterunited: "Man United", manchestercity: "Man City", barca: "Barcelona", spurs: "Tottenham", gunners: "Arsenal",
  bvb: "Dortmund", juve: "Juventus", parissaintgermain: "PSG", gala: "Galatasaray", villa: "Aston Villa",
  okc: "Thunder", cavs: "Cavaliers", wolves: "Timberwolves", mavs: "Mavericks", sixers: "76ers", philly: "76ers", dubs: "Warriors", gsw: "Warriors",
};

// vol is the per-tick (30 min) volatility. Prices drift back toward base, so
// holdings are capped — otherwise "buy the dip" would print unlimited money.
const MAX_SHARES = 10_000;
const STOCKS = {
  GOON: { name: "Gooniverse Corp", base: 100, vol: 0.02 },
  BRGR: { name: "Burger Barn", base: 40, vol: 0.018 },
  BYTE: { name: "Bytecraft", base: 250, vol: 0.03 },
  LEAF: { name: "Greenleaf Farms", base: 60, vol: 0.015 },
  MOON: { name: "Moonshot Rockets", base: 15, vol: 0.06 },
  KOPE: { name: "Kopecoin", base: 5, vol: 0.09 },
};

// perk keys: work, gather, business, interest, daily (fractions), members (extra slots)
const PROJECTS = {
  clubhouse: { name: "Clubhouse", emoji: "🏠", cost: 50000, hours: 6, perk: { work: 0.05 }, desc: "+5% from .work for every member" },
  dock: { name: "Fishing Dock", emoji: "⚓", cost: 80000, hours: 8, perk: { gather: 0.1 }, desc: "+10% from fish, hunt and mine" },
  billboard: { name: "Billboard", emoji: "🪧", cost: 120000, hours: 12, perk: { business: 0.05 }, desc: "+5% business income for members" },
  vault: { name: "Team Vault", emoji: "🏦", cost: 200000, hours: 24, perk: { interest: 0.25 }, desc: "+25% bank interest for members" },
  hq: { name: "Headquarters", emoji: "🏢", cost: 500000, hours: 48, perk: { work: 0.1, members: 10 }, desc: "+10% .work and 10 more member slots" },
  stadium: { name: "Stadium", emoji: "🏟️", cost: 2000000, hours: 72, perk: { daily: 0.2 }, desc: "+20% from .daily for every member" },
};

const TRIPS = {
  picnic: { name: "Picnic in the Park", emoji: "🧺", cost: 800, love: 5 },
  beach: { name: "Beach Weekend", emoji: "🏖️", cost: 4000, love: 10 },
  mountains: { name: "Mountain Cabin", emoji: "🏔️", cost: 9000, love: 16 },
  paris: { name: "Paris Getaway", emoji: "🗼", cost: 20000, love: 24 },
  safari: { name: "Safari Adventure", emoji: "🦁", cost: 45000, love: 32 },
  space: { name: "Orbital Hotel", emoji: "🚀", cost: 250000, love: 60 },
};

// weight is out of 100; income scales earnings, prices scales shop prices,
// drift nudges stocks per tick, interest scales bank and loan rates.
const WEATHERS = [
  { id: "stable", name: "Stable", emoji: "🌤️", weight: 33, income: 1, prices: 1, drift: 0.001, interest: 1, desc: "Business as usual." },
  { id: "boom", name: "Boom", emoji: "☀️", weight: 20, income: 1.25, prices: 1.1, drift: 0.008, interest: 1, desc: "+25% income everywhere, stocks drift up, shops a little pricier." },
  { id: "recession", name: "Recession", emoji: "🌧️", weight: 15, income: 0.8, prices: 0.85, drift: -0.009, interest: 0.8, desc: "−20% income, stocks slide, but shops are on sale." },
  { id: "inflation", name: "Inflation", emoji: "🔥", weight: 12, income: 1.05, prices: 1.3, drift: 0.003, interest: 1.5, desc: "Shops +30%, bank interest and loan fees ×1.5." },
  { id: "storm", name: "Storm", emoji: "⛈️", weight: 10, income: 0.9, prices: 1, drift: -0.004, interest: 1, desc: "Uninsured properties can be damaged. −10% income." },
  { id: "goldrush", name: "Gold Rush", emoji: "🪙", weight: 10, income: 1, prices: 1, drift: 0.002, interest: 1, mining: 2, desc: "Mining pays double." },
];

// What `.work` does, chosen with `.job`. `pay` is per shift, before bonuses.
// Where two jobs share a level, one is steady and the other is all tips and luck.
const JOBS = {
  dogwalker: { name: "Dog Walker", emoji: "🐕", level: 1, pay: [130, 190], did: ["walked six very energetic dogs", "chased a runaway poodle through the park", "were walked by a very large husky"] },
  busker: { name: "Street Musician", emoji: "🎸", level: 1, pay: [40, 290], did: ["played outside the train station", "took requests in the market square", "sang the same song eleven times"] },
  delivery: { name: "Pizza Delivery", emoji: "🍕", level: 3, pay: [190, 250], did: ["delivered pizzas across town", "found the house with no number on it", "got there in 29 minutes flat"] },
  chef: { name: "Chef", emoji: "🍳", level: 5, pay: [240, 320], did: ["survived the dinner rush", "invented a new soup by accident", "cooked for a party of thirty"] },
  mechanic: { name: "Mechanic", emoji: "🔧", level: 8, pay: [320, 400], did: ["brought an old engine back to life", "found out what that noise was", "changed forty tyres"] },
  streamer: { name: "Streamer", emoji: "🎮", level: 8, pay: [80, 680], did: ["streamed for six hours straight", "rage-quit live on camera", "went viral for falling off a chair"] },
  teacher: { name: "Teacher", emoji: "📚", level: 12, pay: [400, 500], did: ["taught fractions to thirty kids", "marked a mountain of homework", "ran the school science fair"] },
  nurse: { name: "Nurse", emoji: "🩺", level: 16, pay: [490, 610], did: ["worked a double shift on the ward", "kept the emergency room calm", "talked someone through their first injection"] },
  developer: { name: "Software Developer", emoji: "💻", level: 20, pay: [590, 730], did: ["fixed a bug by adding two more", "shipped on a Friday and got away with it", "spent the day on one missing bracket"] },
  dj: { name: "DJ", emoji: "🎧", level: 20, pay: [200, 1180], did: ["packed the dance floor", "DJ'd a wedding until 3 a.m.", "played the festival's sunset set"] },
  lawyer: { name: "Lawyer", emoji: "💼", level: 25, pay: [710, 890], did: ["won a case on a technicality", "read a 400-page contract", "objected eleven times"] },
  pilot: { name: "Pilot", emoji: "✈️", level: 30, pay: [850, 1050], did: ["landed smoothly in a storm", "flew overnight across the ocean", "got a round of applause on landing"] },
  astronaut: { name: "Astronaut", emoji: "🚀", level: 40, pay: [1150, 1450], did: ["fixed a solar panel on a spacewalk", "grew lettuce in orbit", "docked with the space station by hand"] },
  moviestar: { name: "Movie Star", emoji: "🎬", level: 40, pay: [300, 2400], did: ["did your own stunts", "cried on cue for nine takes", "walked the red carpet"] },
};

const COMMANDS_PER_LEVEL = 50;
const CRIME_LEVEL = 3;
const RETIRE_LEVEL = 20;
/** What a level opens up besides jobs, for the level-up message. */
const UNLOCKS = {
  [CRIME_LEVEL]: "Crime, heists and the black market",
  [RETIRE_LEVEL]: "Retirement, and a new generation",
};

const BEG_DONORS = [
  "A kind grandma", "A passing tourist", "Some guy in a suit", "A street musician", "A confused pigeon",
  "Your old teacher", "A billionaire on a scooter", "A sleepy security guard", "A food-truck owner",
];

// Gather tables: coins min/max per catch, weight out of the table's total.
const GATHER = {
  fish: {
    verb: "went fishing", tool: "rod", rare: ["pearl", "goldfish"],
    table: [
      { name: "an old boot", emoji: "🥾", min: 0, max: 15, weight: 8 },
      { name: "a sardine", emoji: "🐟", min: 60, max: 140, weight: 35 },
      { name: "a salmon", emoji: "🍣", min: 150, max: 300, weight: 28 },
      { name: "a tuna", emoji: "🐟", min: 300, max: 550, weight: 18 },
      { name: "a swordfish", emoji: "🗡️", min: 600, max: 1000, weight: 8 },
      { name: "a shark (it was not happy)", emoji: "🦈", min: 1100, max: 1800, weight: 3 },
    ],
  },
  hunt: {
    verb: "went hunting", tool: "bow", rare: ["pelt", "antler"],
    table: [
      { name: "absolutely nothing", emoji: "🍃", min: 0, max: 10, weight: 10 },
      { name: "a rabbit", emoji: "🐇", min: 70, max: 150, weight: 34 },
      { name: "a pheasant", emoji: "🐦", min: 140, max: 280, weight: 26 },
      { name: "a wild boar", emoji: "🐗", min: 300, max: 560, weight: 18 },
      { name: "a deer", emoji: "🦌", min: 550, max: 950, weight: 9 },
      { name: "a bear (you ran)", emoji: "🐻", min: 1000, max: 1700, weight: 3 },
    ],
  },
  mine: {
    verb: "went mining", tool: "pickaxe", rare: ["diamond", "fossil"],
    table: [
      { name: "a pile of gravel", emoji: "🪨", min: 0, max: 20, weight: 10 },
      { name: "coal", emoji: "⚫", min: 70, max: 140, weight: 34 },
      { name: "iron ore", emoji: "🔩", min: 150, max: 290, weight: 26 },
      { name: "silver", emoji: "🥈", min: 300, max: 560, weight: 18 },
      { name: "gold", emoji: "🥇", min: 600, max: 1000, weight: 9 },
      { name: "a ruby", emoji: "🔴", min: 1100, max: 1800, weight: 3 },
    ],
  },
};

const QUESTS = [
  { id: "work", text: "Work {n} times", n: [2, 4], reward: [700, 1200] },
  { id: "fish", text: "Go fishing {n} times", n: [1, 3], reward: [500, 900] },
  { id: "hunt", text: "Go hunting {n} times", n: [1, 3], reward: [500, 900] },
  { id: "mine", text: "Go mining {n} times", n: [1, 3], reward: [500, 900] },
  { id: "beg", text: "Beg {n} times", n: [2, 4], reward: [300, 600] },
  { id: "deposit", text: "Deposit {n} into the bank", n: [1000, 5000], money: true, reward: [400, 800] },
  { id: "give", text: "Send coins to another player", n: [1, 1], reward: [400, 700] },
  { id: "buy", text: "Buy {n} item(s) from a shop", n: [1, 2], reward: [400, 800] },
  { id: "earn", text: "Earn {n} from any job", n: [2000, 6000], money: true, reward: [800, 1500] },
  { id: "npc", text: "Talk to {n} NPC(s)", n: [1, 2], reward: [300, 600] },
];

// The day's personal vibe. Effects are fractions applied to that activity.
const VIBES = [
  { name: "Grindset", emoji: "💼", effect: { work: 0.15 }, desc: "+15% from .work" },
  { name: "Outdoorsy", emoji: "🌲", effect: { gather: 0.15 }, desc: "+15% from fish, hunt and mine" },
  { name: "Lucky", emoji: "🍀", effect: { crime: 0.1 }, desc: "+10% crime success" },
  { name: "Romantic", emoji: "💘", effect: { love: 0.5 }, desc: "Love gains ×1.5" },
  { name: "Sleepy", emoji: "😴", effect: { work: -0.1 }, desc: "−10% from .work. Maybe nap?" },
  { name: "Zen", emoji: "🧘", effect: {}, desc: "No buffs, no worries." },
  { name: "Main Character", emoji: "🎬", effect: { work: 0.05, gather: 0.05, crime: 0.05 }, desc: "+5% to work, gathering and crime" },
  { name: "Cursed", emoji: "🪦", effect: { crime: -0.15 }, desc: "−15% crime success. Stay home." },
  { name: "Generous", emoji: "🤲", effect: { daily: 0.1 }, desc: "+10% from .daily" },
];

const NPCS = [
  { name: "Old Fisherman Joe", emoji: "🎣" }, { name: "Madame Zora", emoji: "🔮" },
  { name: "Banker Bob", emoji: "🏦" }, { name: "Shady Steve", emoji: "🕶️" },
  { name: "Granny Mae", emoji: "👵" }, { name: "Captain Rex", emoji: "🏴‍☠️" },
  { name: "Professor Quill", emoji: "🎓" }, { name: "DJ Bassline", emoji: "🎧" },
];

// Who turns up when something is auctioned. `pays` is a share of the item's
// price. An unsold item comes back and can be tried again, so what matters is
// the average of an actual sale: it has to stay under the cheapest shop price
// (about 68%), or buying to auction would print money.
const BIDDERS = [
  { kind: "rich", weight: 15, pays: [1.2, 1.8], who: [
    { name: "Baron Von Moneybags", emoji: "🎩", how: "didn't even look at the price" },
    { name: "Lady Diamante", emoji: "👑", how: "bought it to match the yacht" },
    { name: "Crypto Chad", emoji: "🕶️", how: "sold one coin and won the room" },
    { name: "Tech Billionaire Ellie", emoji: "🚀", how: "wanted one for every house" },
    { name: "Sir Reginald Goldsworth", emoji: "🧐", how: "outbid himself twice" },
  ] },
  { kind: "poor", weight: 60, pays: [0.2, 0.5], who: [
    { name: "Broke Barry", emoji: "🥲", how: "counted out every last coin" },
    { name: "Student Sam", emoji: "🎒", how: "gave up lunch for a month" },
    { name: "Coupon Cathy", emoji: "🎟️", how: "asked if there was a discount" },
    { name: "Couch Carl", emoji: "🛋️", how: "found the money behind the cushions" },
    { name: "Penny-Pincher Pat", emoji: "🪙", how: "smashed open a piggy bank" },
  ] },
  { kind: "none", weight: 25 },
];

const NAMES = [
  "Ava", "Leo", "Mia", "Noah", "Zara", "Eli", "Luna", "Kai", "Nia", "Omar", "Ivy", "Ezra", "Ruby", "Theo",
  "Ama", "Tobi", "Sade", "Femi", "Ada", "Chidi", "Kemi", "Jude", "Lola", "Max", "Sam", "Rio", "Yara", "Nova",
];

module.exports = {
  CURRENCY, MIN, HOUR, DAY,
  ITEMS, SHOP_POOL, BLACK_POOL, PROPERTIES, BUSINESSES, SPORTS, NICKNAMES, STOCKS, MAX_SHARES, PROJECTS, TRIPS,
  WEATHERS, JOBS, COMMANDS_PER_LEVEL, CRIME_LEVEL, RETIRE_LEVEL, UNLOCKS, BEG_DONORS, GATHER, QUESTS, VIBES, NPCS, BIDDERS, NAMES,
};
