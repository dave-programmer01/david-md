/**
 * Requests waiting on a reply: a date, a proposal, a trade, an unconfirmed
 * crime. In memory on purpose — they live for a minute or two, and losing them
 * to a restart costs nobody anything.
 */
const map = new Map();
const key = (kind, id) => `${kind}:${id}`;

function peek(kind, id) {
  const entry = map.get(key(kind, id));
  if (!entry) return null;
  if (entry.expires < Date.now()) {
    map.delete(key(kind, id));
    return null;
  }
  return entry;
}

function put(kind, id, data, ttl) {
  for (const [k, v] of map) if (v.expires < Date.now()) map.delete(k);
  map.set(key(kind, id), { ...data, expires: Date.now() + ttl });
}

const drop = (kind, id) => map.delete(key(kind, id));

module.exports = { peek, put, drop };
