const S = require("../../settings");

/**
 * OpenAI, over plain HTTPS (the Responses API). Everything AI in the bot goes
 * through respond(); what to say and which commands to run is davy.js's job.
 */
const ENDPOINT = "https://api.openai.com/v1/responses";

const isConfigured = () => !!S.OPENAI_API_KEY;

/** What went wrong, for the chat. OpenAI's own wording can include part of the key. */
function explain(status, error) {
  const code = String(error?.code || error?.type || "");
  if (status === 401) return "OpenAI didn't accept the API key. The owner should check *OPENAI_API_KEY*.";
  if (/insufficient_quota|credit_balance|spend_limit|usage_limit/.test(`${code} ${error?.type}`)) {
    return "The OpenAI account is out of credit or has hit its spending limit. The owner can sort that out at platform.openai.com.";
  }
  if (status === 429) return "OpenAI is busy right now. Try again in a minute.";
  if (code === "model_not_found") return `OpenAI has no model called "${S.OPENAI_MODEL}" for this key. The owner should check *OPENAI_MODEL*.`;
  return "OpenAI couldn't answer that just now. Try again in a minute.";
}

/**
 * Ask the model. `input` is a list of { role, content } messages. Returns
 * { text, calls }, where calls are the tools it wants run, as { name, args }.
 */
async function respond({ input, tools = [] }) {
  if (!isConfigured()) throw new Error("There's no OpenAI key yet. The owner needs to set *OPENAI_API_KEY*.");

  let res;
  let data;
  try {
    res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${S.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: S.OPENAI_MODEL,
        input,
        ...(tools.length ? { tools } : {}),
        reasoning: { effort: "low" },
        max_output_tokens: 4000, // thinking counts towards this too
        store: false, // OpenAI needn't keep people's chats for us
      }),
      signal: AbortSignal.timeout(60_000),
    });
    data = await res.json().catch(() => ({}));
  } catch (err) {
    console.error("OpenAI unreachable:", err.message);
    throw new Error("I couldn't reach OpenAI. Try again in a minute.");
  }
  if (!res.ok) {
    const detail = res.status === 401 ? "" : ` ${String(data.error?.message || "").slice(0, 200)}`;
    console.error(`OpenAI said ${res.status} ${data.error?.code || data.error?.type || ""}${detail}`);
    throw new Error(explain(res.status, data.error));
  }

  const text = [];
  const calls = [];
  for (const item of data.output || []) {
    if (item.type === "message") {
      for (const part of item.content || []) text.push(part.text || part.refusal || "");
    } else if (item.type === "function_call") {
      try {
        calls.push({ name: item.name, args: JSON.parse(item.arguments || "{}") });
      } catch {} // cut off mid-call; there's nothing safe to run
    }
  }
  return { text: text.join("\n").trim(), calls };
}

module.exports = { respond, isConfigured };
