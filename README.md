# David-MD

A multi-purpose WhatsApp bot with **269 commands** — stickers, group moderation,
downloads, media editing, a full community economy game and more. Deploy your own copy in a couple of minutes.

---

## Setting it up

### 1. Get your session ID

**→ [unique-reflection-production-5cfa41b1.up.railway.app](https://unique-reflection-production-5cfa41b1.up.railway.app)**

Enter your WhatsApp number and you'll get an 8-character code. Link it on your
phone:

> **WhatsApp → Settings → Linked Devices → Link a Device → Link with phone number instead**

Your session ID is then sent to you **on WhatsApp**, as a message to yourself.

### 2. Put it in `config.js`

Download this repo, open **`config.js`**, and paste the ID between the quotes:

```js
const SESSION_ID = "David~eyJub2lzZUtleSI6...";
```

It's a long string — a few thousand characters. Copy the whole thing; a partial
paste is the single most common setup problem, and the bot will tell you if that
happened.

That's the only edit you need. Everything else in `config.js` is optional.

> ### ⚠️ Your session ID is a full WhatsApp login
>
> Anyone who reads it can control your account. Never post `config.js`, or a
> screenshot of it, anywhere. Never push it to a **public** GitHub repo.

### 3. Deploy

<details open>
<summary><b>VPS or any Linux box</b></summary>

```bash
npm install
npm start
```

To keep it running after you close the terminal:

```bash
npm install -g pm2
pm2 start index.js --name david-md
pm2 save && pm2 startup
```

You'll need `ffmpeg` for media commands and `yt-dlp` for downloads:

```bash
sudo apt install -y ffmpeg python3
sudo curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp \
  -o /usr/local/bin/yt-dlp && sudo chmod a+rx /usr/local/bin/yt-dlp
```

</details>

<details>
<summary><b>Docker</b> — everything bundled, nothing to install</summary>

```bash
docker compose up -d
```

No environment variables needed — your session ID is already in `config.js`.

```bash
docker compose logs -f      # watch it start
docker compose restart      # restart
docker compose down         # stop
```

</details>

<details>
<summary><b>Railway</b></summary>

1. **New Project → Deploy from GitHub repo →** pick **`david-md`**
   Point it at *this repo*, not a folder containing it. Railway needs the
   `Dockerfile` at the root of what it builds; if it reports
   *"could not determine how to build the app"* it's looking one level too high
   — open **Settings → Root Directory** and set it to `david-md`.
2. **Variables →** add `SESSION_ID` with the ID from the pairing site.
   (You can paste it into `config.js` instead, but only if your copy of the
   repo is **private** — the variable is safer.)
3. **Variables →** optionally add `OWNER_NUMBER`, `OWNER_NAME`, `BOT_NAME`,
   `PREFIX`, `MODE`.
4. **Add a volume** — this one matters. **Settings → Volumes → Add**, mount
   path `/app/session`. Without it, every redeploy throws away the signal keys
   the bot has accumulated and group messages start failing to decrypt.
5. **Add Redis** — this keeps your settings and everyone's economy balances.
   In the project: **New → Database → Redis**. Then in the bot's service:
   **Variables →** add `REDIS_URL` with the value `${{Redis.REDIS_URL}}`.
   (Railway allows one volume per service, and the session is using it.)

The startup log should say `Redis connected`. If it says `Redis unavailable`,
the bot still runs, but nothing is being kept — check the variable.

`railway.json` already selects the Dockerfile builder and sets the restart
policy, so `.restart` and `.update` bring the bot back up.

</details>

<details>
<summary><b>Pterodactyl panel</b></summary>

1. Create a **Node.js** server (Node 20+)
2. Upload the ZIP, unarchive it, move the files to `/home/container`
3. Edit `config.js` in the panel's file editor and paste your session ID
4. Console: `npm install` — this brings ffmpeg with it
5. Startup command: `node index.js`, then press **Start**

For downloads, drop `yt-dlp` and `deno` next to the bot — no root needed, and
they're picked up automatically.

**→ [Full step-by-step guide with screenshots of every value](docs/PANEL.md)**

</details>

<details>
<summary><b>Heroku</b></summary>

Heroku deploys from GitHub, and your `config.js` contains a live login — so
**do not fork this repo**. Forks of a public repo can never be made private.

1. Download this repo as a ZIP and unzip it
2. Edit `config.js` with your session ID
3. Create a **new private repository** on GitHub and push the folder to it
4. In Heroku: **New → Create new app → Deploy → GitHub →** pick your private repo
5. **Resources →** turn the `worker` dyno on (not `web`)

**Add the Postgres add-on.** Heroku deletes all files roughly every 24 hours, so
without a database every setting you change in chat resets daily. The add-on
fills in `DATABASE_URL` automatically and the bot picks it up.

</details>

---

## Using it

Send `.menu` for the full command list. Some things to try first:

| Command | What it does |
|---|---|
| `.ping` | Check it's alive, with latency |
| `.sticker` | Send a photo captioned `.sticker` |
| `.alive` | Status card |
| `.menu group` | Just the group commands |

### Make it yours

```
.setprefix !          change . to something else
.setname MyBot        rename it in the menu
.setowner Your Name   the name shown as owner
.setalive <text>      custom status message (reply to an image to add a picture)
.setstickername Pack  the pack name on your stickers
.mode public          let anyone use it (default is owner-only)
```

Settings apply instantly — no restart.

### Davy, the AI

Start a message with **Davy** and say what you want. No prefix needed.

```
Davy how are you              chats back
Davy play something chill     picks a song and plays it
Davy make this a sticker      reply to a photo with it
Davy kick @user               same as .kick @user
```

Reply to anything he sends and he answers, no name needed.

He's rude to everybody except you, as a joke. To change that, edit `NICE` and
`MEAN` in `src/utils/providers/davy.js`.

He runs commands as whoever is asking, so a member who can't `.kick` can't get
Davy to do it either. Owner commands and drastic ones, like removing everyone,
only run when you say the command's own name.

He needs an OpenAI key: make one at [platform.openai.com](https://platform.openai.com/api-keys),
add some credit, and set it as `OPENAI_API_KEY` in your host's variables. Anyone
who can use your bot can spend that credit, so set a monthly spending limit on
OpenAI's site too. What people say to Davy, and the message they're replying to,
is sent to OpenAI; other messages aren't, unless you turn on `.chatbot`.

### In groups

Make the bot an **admin** and it can moderate:

```
.antilink on          delete group invite links
.welcome on           greet new members
.warn @user spamming  three warnings and they're removed
.kick @user           remove someone
.fumigate             remove everyone except admins
.mute 30              lock the group for 30 minutes
```

WhatsApp lets any group admin delete anyone's messages, and nothing can prevent
that. When an admin deletes one of *yours*, though, the bot sends it straight
back, unless you deleted it yourself. This is always on and has nothing to do
with `.antidelete`, which reposts everyone else's deleted messages. It remembers
messages while it's running, so a restart forgets the ones from before it.

### Community economy

A multiplayer game for your groups: jobs, banking, a stock market, businesses,
property, auctions, blackjack, sports betting, relationships, families, teams, and (pretend)
crime with getaway cars and player juries. Balances follow each player across every group the bot is in.

```
.mode public          let everyone play — the bot is owner-only by default
.economy              every economy command, by section
.register <username>  how each player joins
.job                  pick a job, then .work every 2 minutes
.bj 500               blackjack, then .hit, .stand or .double
.flip 500             double or nothing
.sporty               football and basketball matches to bet on, every 5 minutes
.rob @user            rob a player; others .join while your car has seats
.heist                rob the bank together for 500k, or end up in jail
.ecoadmin stats       owner tools: stats, give, take, level, reset, rejoin
```

Rename it with `ECONOMY_NAME` in `config.js`.

Balances live in `data/`, next to your settings. On a host that wipes its disk
(Heroku, Railway) set up the database described above first, or everyone's
progress is lost on the next restart.

---

## Troubleshooting

**"NO SESSION ID FOUND"** — `config.js` still has the placeholder. Paste your ID
between the quotes.

**"SESSION ID LOOKS TOO SHORT"** — the paste got cut off. Copy the whole message
again; it's a few thousand characters.

**"LOGGED OUT"** — the session was unlinked. On your phone, remove the device
under Linked Devices, then generate a fresh session ID.

**`npm error code EALLOWGIT`** — a host that blocks git fetching (most panels
do). Nothing is fetched from git any more; if you hit this, you're on an older
copy — re-download the repo.

**Media commands fail** — `ffmpeg` isn't installed. Use the Docker image, or
install it (see the VPS section).

**Downloads fail** — `yt-dlp` isn't installed, or the site changed. Update it
with `yt-dlp -U`. These commands depend on third-party sites and break from time
to time; that is inherent to what they do, not a bug in the bot.

**"Sign in to confirm you're not a bot"** — YouTube refuses most datacentre
addresses, which is what every cloud host has. Retrying, other player clients
and Proof-of-Origin tokens don't lift it.

Songs carry on regardless: `.play`, `.song`, `.yta` and `.spotify` fall back to
SoundCloud and say so when they do. Many official uploads there are locked, so
you may get someone's re-upload; adding the artist's name helps.

To get YouTube itself back, videos included, give the bot YouTube cookies. An
account used from a datacentre can get flagged or banned, so use a spare one,
never your main one:

1. Open a private browser window and sign in to YouTube with the spare account.
2. Export the youtube.com cookies with a "cookies.txt" extension, then close the
   window without signing out. YouTube replaces the cookies of open sessions.
3. Set `YT_COOKIES` in your host's variables to the *contents* of that file (on
   Railway: Variables → New Variable), or to its path if you can upload files.

Those cookies are a login. Never post them in a chat or commit them. When they
expire, `.video` says so; export fresh ones.

**Instagram: "wouldn't give this server that post" / profile lookups fail** —
Instagram rate-limits logged-out requests from datacentre IPs far sooner than
from phones, and shows cloud servers a login wall for most profile pages. Public
posts usually work again after a few minutes. If they keep failing, export
Instagram cookies from a logged-in browser (a "cookies.txt" extension does it)
and set `IG_COOKIES` to the file's contents or its path. That also enables stories.
The same caveat as YouTube applies: use a spare account, not your main one.

**Settings or balances keep resetting** — your host wipes its disk and there's no
database. Add Redis on Railway, or the Postgres add-on on Heroku.

**Davy says there's no OpenAI key** — set `OPENAI_API_KEY` in your host's
variables (or `config.js`). Until then he still runs commands said outright,
like "Davy ping".

---

## Development

```bash
npm run check     # loads all 269 commands, validates the registry, renders the menu
npm run test:economy   # plays through the whole economy, then fuzzes it
npm run test:hangman   # plays hangman through the real message handler
```

Commands live in `src/commands/<category>/`. A file exports one command or an
array of them:

```js
module.exports = {
  name: "hello",
  aliases: ["hi"],
  category: "Utility",         // one of the 13 menu categories
  desc: "Say hello",
  usage: ".hello",
  permission: "public",        // public | group | admin | botAdmin | sudo | owner
  execute: async (ctx) => ctx.reply("Hi!"),
};
```

Add the name to `MENU_ORDER` in `src/lib/registry.js` to place it in the menu.
