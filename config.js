// ═══════════════════════════════════════════════════════════════════════
//
//    ██████╗  █████╗ ██╗   ██╗██╗██████╗       ███╗   ███╗██████╗
//    ██╔══██╗██╔══██╗██║   ██║██║██╔══██╗      ████╗ ████║██╔══██╗
//    ██║  ██║███████║╚██╗ ██╔╝██║██║  ██║█████╗██╔████╔██║██║  ██║
//    ██║  ██║██╔══██║ ╚████╔╝ ██║██║  ██║╚════╝██║╚██╔╝██║██║  ██║
//    ██████╔╝██║  ██║  ╚██╔╝  ██║██████╔╝      ██║ ╚═╝ ██║██████╔╝
//    ╚═════╝ ╚═╝  ╚═╝   ╚═╝   ╚═╝╚═════╝       ╚═╝     ╚═╝╚═════╝
//
//   THIS IS THE ONLY FILE YOU NEED TO EDIT.
//
//   1. Get your SESSION ID from https://unique-reflection-production-5cfa41b1.up.railway.app
//   2. Paste it between the quotes on the SESSION_ID line below.
//   3. Save this file, then deploy. That's it.
//
// ═══════════════════════════════════════════════════════════════════════
//
//   ⚠️  YOUR SESSION ID IS A FULL WHATSAPP LOGIN.
//
//   Anyone who reads it can control your WhatsApp account.
//
//   • NEVER post this file, or a screenshot of it, anywhere.
//   • NEVER push it to a PUBLIC GitHub repo.
//     If you need it on GitHub (for Heroku), make a NEW PRIVATE repo.
//     Do NOT "Fork" — forks of a public repo can never be made private.
//
// ═══════════════════════════════════════════════════════════════════════

// ─── PASTE YOUR SESSION ID HERE ────────────────────────────────────────
// It is a long string that starts with "David~". Paste the WHOLE thing —
// it is a few thousand characters, so make sure you copied the very end too.

const SESSION_ID = ""

// ─── YOUR DETAILS ──────────────────────────────────────────────────────

// Your WhatsApp number: country code + number, digits only.
// No "+", no spaces, no dashes.   Example: "2348012345678"
const OWNER_NUMBER = "";

// The name the bot shows as its owner.
const OWNER_NAME = "David";

// What your bot calls itself.
const BOT_NAME = "David-md";

// The name of the community economy game (.economy).
const ECONOMY_NAME = "Gooniverse Economy";

// ─── BEHAVIOUR ─────────────────────────────────────────────────────────

// The character you type before every command.  "." means you type ".ping"
const PREFIX = ".";

// "private" → only YOU can use the bot.
// "public"  → anyone in any chat can use it.
const MODE = "private";

// Automatically reject incoming calls.
const REJECT_CALLS = false;

// Show as "online" all the time.
const ALWAYS_ONLINE = false;

// React with ⏳ / ✅ while a command runs.
const AUTO_REACT = true;

// Default sticker pack name / author (change with .setstickername in chat).
const STICKER_PACK = "David-md";
const STICKER_AUTHOR = "David";

// ─── OPTIONAL: DAVY, THE AI ────────────────────────────────────────────
// "Davy hi" chats, "Davy play something chill" plays a song. Needs an OpenAI
// key from platform.openai.com/api-keys, on an account with credit.
// The key spends your money, so treat it like a password: on a host with a
// Variables page, set it there under the same name instead of here.
// Without one, Davy still runs commands said outright, like "Davy ping".

const OPENAI_API_KEY = "";

// Which OpenAI model Davy uses. This one is quick and very cheap.
const OPENAI_MODEL = "gpt-6-luna";

// ─── OPTIONAL: DATABASE ────────────────────────────────────────────────
// Leave empty and your settings are saved to files in the data/ folder.
// That is what you want on a VPS, a panel, or Docker.
//
// ONLY fill one of these in if your host deletes files on restart (Heroku,
// Railway) — without a database, settings and economy balances would reset.
// Both contain a password: on a host with a Variables page, set them there
// under the same name instead of here. If both are set, Redis is used.

// Postgres:  postgres://user:pass@host:5432/dbname
const DATABASE_URL = "";

// Redis:  redis://default:pass@host:6379
const REDIS_URL = "";

// ═══════════════════════════════════════════════════════════════════════
//   Nothing below this line needs to be changed.
// ═══════════════════════════════════════════════════════════════════════

module.exports = {
  SESSION_ID,
  OWNER_NUMBER,
  OWNER_NAME,
  BOT_NAME,
  ECONOMY_NAME,
  PREFIX,
  MODE,
  REJECT_CALLS,
  ALWAYS_ONLINE,
  AUTO_REACT,
  STICKER_PACK,
  STICKER_AUTHOR,
  OPENAI_API_KEY,
  OPENAI_MODEL,
  DATABASE_URL,
  REDIS_URL,
};
