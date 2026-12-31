const fs = require("fs");
const os = require("os");
const path = require("path");

/**
 * Browser cookies for sites that turn servers away, from an environment
 * variable holding either the path of a cookies.txt or the text of one. The
 * text is for hosts like Railway, where there is nowhere to upload a file.
 *
 * Cookies are a login: they're never logged, and only this user can read the copy.
 */
const written = new Map(); // variable -> { value, file }

/** Undo what a one-line variable box does to a tab-separated file. */
function tidy(text) {
  const lines = String(text).replace(/\\n/g, "\n").replace(/\\t/g, "\t").split(/\r?\n/).map((line) => {
    if (!line.trim() || (line.startsWith("#") && !line.startsWith("#HttpOnly_"))) return null;
    const cells = line.includes("\t") ? line.split("\t") : line.trim().split(/ +/);
    return cells.length >= 7 ? [...cells.slice(0, 6), cells.slice(6).join(" ")].join("\t") : null;
  });
  return lines.filter(Boolean);
}

/** The cookies.txt to use, or null if the variable is empty or has no cookies for that site. */
function file(variable, site) {
  const value = process.env[variable];
  if (!value) return null;
  if (!value.includes("\n") && value.length < 1024 && fs.existsSync(value)) return value;
  if (written.get(variable)?.value === value) return written.get(variable).file;

  const lines = tidy(value);
  let out = null;
  if (lines.some((line) => line.split("\t")[0].replace("#HttpOnly_", "").endsWith(site))) {
    out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cookies-")), "cookies.txt");
    fs.writeFileSync(out, `# Netscape HTTP Cookie File\n\n${lines.join("\n")}\n`, { mode: 0o600 });
  } else console.log(`⚠️  ${variable} is ignored: it's neither a file on this server nor the text of a cookies.txt with ${site} cookies.`);
  written.set(variable, { value, file: out });
  return out;
}

module.exports = { file };
