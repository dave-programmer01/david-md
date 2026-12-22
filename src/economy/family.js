const core = require("./core");
const { NAMES } = require("./data");

/** Validate a chosen child's name, or pick one nobody in the family has. */
function childName(text, siblings) {
  const taken = new Set(siblings.map((k) => k.name.toLowerCase()));
  const name = String(text || "").trim();
  if (!name) return core.pick(NAMES.filter((n) => !taken.has(n.toLowerCase()))) || "Junior";
  if (!/^[\p{L}][\p{L}' -]{1,19}$/u.test(name)) core.fail("❌ Names are 2–20 letters.");
  if (taken.has(name.toLowerCase())) core.fail(`❌ There's already a ${name} in the family.`);
  return name[0].toUpperCase() + name.slice(1);
}

module.exports = { childName };
