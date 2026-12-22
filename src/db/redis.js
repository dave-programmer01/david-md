const S = require("../settings");

const PREFIX = "david:"; // each collection is one Redis hash, e.g. david:settings
const FLUSH_MS = 100;
const BOOT_MS = 30_000;

/**
 * Redis-backed store, same interface as JsonStore.
 *
 * Everything is loaded into memory on init and served from there, like the
 * Postgres store. Writes differ: they are collected for a moment and sent as a
 * single MULTI, so changes made together (both sides of a coin transfer) are
 * saved together or not at all.
 *
 * Nothing waits on the network. If Redis goes away mid-flight the bot carries
 * on from memory, and the unsaved changes are retried until it is back.
 */
class RedisStore {
  constructor(url = S.REDIS_URL) {
    this.url = url;
    this.label = "Redis";
    this.cache = new Map();
    this.dirty = new Map(); // collection -> { cleared, keys }
    this.timer = null;
    this.writing = null;
    this.failures = 0;
    this.ready = false;
  }

  async init() {
    let createClient;
    try {
      ({ createClient } = require("redis"));
    } catch {
      throw new Error("REDIS_URL is set but the 'redis' package is missing. Run: npm install redis");
    }

    let lastError = null;
    this.client = createClient({
      url: this.url,
      // Fail fast while disconnected: this class does its own queueing, and a
      // second hidden queue would replay stale values after an outage.
      disableOfflineQueue: true,
      pingInterval: 60_000,
      socket: {
        connectTimeout: 5_000,
        reconnectStrategy: (retries, cause) => {
          // A wrong password won't fix itself; don't spend the whole boot on it.
          if (!this.ready && /WRONGPASS|NOAUTH/.test(cause?.message)) return cause;
          return Math.min(10_000, 250 * 2 ** Math.min(retries, 6));
        },
      },
    });
    this.client.on("error", (err) => {
      if (this.ready && !this.down) console.error(`⚠️  Redis connection lost (${reason(err)}) — changes are kept in memory until it's back.`);
      if (this.ready) this.down = true;
      lastError = err;
    });
    this.client.on("ready", () => {
      if (this.down) console.log("🗄️  Redis is back.");
      this.down = false;
      if (this.dirty.size) this._schedule(0);
    });

    // A private network can take a few seconds to come up next to a freshly
    // started container, so the first refusals are normal.
    let timer;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(lastError || new Error("timed out")), BOOT_MS);
      });
      await Promise.race([this.client.connect(), deadline]);

      let count = 0;
      for (const hash of await this.client.keys(`${PREFIX}*`)) {
        const data = {};
        for (const [key, value] of Object.entries(await this.client.hGetAll(hash))) {
          data[key] = JSON.parse(value);
          count += 1;
        }
        this.cache.set(hash.slice(PREFIX.length), data);
      }
      this.ready = true;
      console.log(`🗄️  Redis connected — ${count} records loaded.`);
    } catch (err) {
      try { this.client.destroy(); } catch {}
      throw new Error(reason(err));
    } finally {
      clearTimeout(timer);
    }
  }

  _local(collection) {
    if (!this.cache.has(collection)) this.cache.set(collection, {});
    return this.cache.get(collection);
  }

  _touch(collection, key) {
    if (!this.dirty.has(collection)) this.dirty.set(collection, { cleared: false, keys: new Set() });
    this.dirty.get(collection).keys.add(key);
    this._schedule(FLUSH_MS);
  }

  _schedule(ms) {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this._flush();
    }, ms);
  }

  /** Send everything that changed. Resolves true if it was saved. */
  _flush() {
    if (this.writing) return this.writing;
    if (!this.dirty.size) return Promise.resolve(true);

    const batch = this.dirty;
    this.dirty = new Map();
    this.writing = this._write(batch)
      .then(() => {
        this.failures = 0;
        return true;
      })
      .catch((err) => {
        // Put the batch back. Only the keys are remembered, so the retry sends
        // whatever the values are by then rather than what they were.
        for (const [collection, old] of batch) {
          const now = this.dirty.get(collection);
          if (!now) this.dirty.set(collection, old);
          else if (!now.cleared) {
            now.cleared = old.cleared;
            for (const key of old.keys) now.keys.add(key);
          }
        }
        if (this.failures === 0 && !this.down) console.error(`⚠️  Could not save to Redis (${reason(err)}) — retrying.`);
        this.failures += 1;
        return false;
      })
      .finally(() => {
        this.writing = null;
        if (this.dirty.size) this._schedule(this.failures ? Math.min(10_000, 500 * 2 ** this.failures) : FLUSH_MS);
      });
    return this.writing;
  }

  async _write(batch) {
    const tx = this.client.multi();
    for (const [collection, { cleared, keys }] of batch) {
      const hash = PREFIX + collection;
      const data = this._local(collection);
      const puts = new Map();
      const gone = [];
      for (const key of keys) {
        if (Object.hasOwn(data, key)) puts.set(key, JSON.stringify(data[key]) ?? "null");
        else gone.push(key);
      }
      if (cleared) tx.del(hash);
      else if (gone.length) tx.hDel(hash, gone);
      if (puts.size) tx.hSet(hash, puts);
    }
    await tx.exec();
  }

  async get(collection, key, fallback = null) {
    const data = this._local(collection);
    return Object.hasOwn(data, key) ? data[key] : fallback;
  }

  async set(collection, key, value) {
    this._local(collection)[key] = value;
    this._touch(collection, key);
    return value;
  }

  async del(collection, key) {
    delete this._local(collection)[key];
    this._touch(collection, key);
  }

  async all(collection) {
    return { ...this._local(collection) };
  }

  async clear(collection) {
    this.cache.set(collection, {});
    this.dirty.set(collection, { cleared: true, keys: new Set() });
    this._schedule(FLUSH_MS);
  }

  /** Save what's left and disconnect — called on shutdown, so it can't dawdle. */
  async close() {
    const until = Date.now() + 5_000;
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    while ((this.writing || this.dirty.size) && Date.now() < until) {
      if (!(await Promise.race([this._flush(), pause(until - Date.now())]))) await pause(200);
    }
    if (this.dirty.size) console.error("⚠️  Redis was unreachable at shutdown — the latest changes were not saved.");
    clearTimeout(this.timer);
    this.client.destroy();
  }
}

const reason = (err) => err?.message || err?.errors?.[0]?.message || err?.code || String(err);

module.exports = RedisStore;
