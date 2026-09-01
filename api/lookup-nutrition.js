// POST /api/lookup-nutrition  ->  { unit, amount, calories, protein }
//
// The browser never sees ANTHROPIC_API_KEY; it lives in this function's
// environment on Vercel. The endpoint is public on the internet, so it also
// checks the caller's Supabase session before spending anything — otherwise
// anyone who found the URL could run up the API bill.
//
// Required environment variables (Vercel -> Settings -> Environment Variables):
//   ANTHROPIC_API_KEY   secret
//   SUPABASE_URL        same value as config.js
//   SUPABASE_ANON_KEY   same value as config.js

import Anthropic from "@anthropic-ai/sdk";

// Must stay in step with UNITS in index.html — the client rescales against
// whichever unit comes back, so an unrecognised one would silently break that.
const UNITS = ["g", "oz", "shrimp", "piece", "cup", "bowl", "serving",
               "ml", "fl oz", "slice", "scoop", "egg"];

const SYSTEM = `You look up nutrition facts for a single food or drink.

Reply with raw JSON and nothing else. No prose, no markdown fences:
{"unit": "<one of: ${UNITS.join(", ")}>", "amount": <number>, "calories": <number>, "protein": <number>}

Describe the most standard, typical version of the item — USDA data or a common
supermarket label. Pick the unit a person would naturally measure it in: "g" for
meat, cheese, or yogurt; "cup" or "ml" for liquids; "piece", "slice", or "egg"
for countable things. "amount" is the portion the calories and protein describe,
so 100 g of chicken breast is {"unit":"g","amount":100,...}. "protein" is grams.
Search the web when you are unsure. If the item is too vague to pin down, reply
with {"error":"too vague"}.`;

const client = new Anthropic();

function parseJSON(text) {
  // The model is asked for bare JSON, but fences and stray prose still happen.
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const block = body.match(/\{[\s\S]*\}/);
  if (!block) return null;
  try {
    return JSON.parse(block[0]);
  } catch {
    return null;
  }
}

function num(v) {
  const n = typeof v === "string" ? parseFloat(v) : v;
  return Number.isFinite(n) ? n : null;
}

async function callerIsSignedIn(token) {
  const { SUPABASE_URL, SUPABASE_ANON_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return false;
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
    });
    return r.ok;
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Use POST." });
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(500).json({ error: "Lookup isn’t configured on the server yet." });
  }

  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token || !(await callerIsSignedIn(token))) {
    return res.status(401).json({ error: "Sign in again, then retry the lookup." });
  }

  const name = String(req.body?.name ?? "").trim();
  if (!name) return res.status(400).json({ error: "Type what you ate first." });
  if (name.length > 120) return res.status(400).json({ error: "That name is too long." });

  try {
    const messages = [{ role: "user", content: `Nutrition facts for: ${name}` }];
    let reply;

    // A web_search turn can stop with pause_turn before it has answered.
    // Pushing the partial turn back resumes it; without this the response
    // comes back empty and looks like a lookup failure.
    for (let attempt = 0; attempt < 4; attempt++) {
      reply = await client.messages.create({
        model: "claude-sonnet-5",
        max_tokens: 4096,
        output_config: { effort: "low" },
        system: SYSTEM,
        tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 3 }],
        messages,
      });
      if (reply.stop_reason !== "pause_turn") break;
      messages.push({ role: "assistant", content: reply.content });
    }

    const text = reply.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n");

    const parsed = parseJSON(text);
    if (!parsed || parsed.error) {
      return res.status(422).json({ error: "Could not find that — try a more specific name." });
    }

    const unit = String(parsed.unit || "").trim();
    const amount = num(parsed.amount);
    const calories = num(parsed.calories);
    const protein = num(parsed.protein);

    // Every field has to be usable, because the client divides by amount to get
    // a per-unit rate. A zero or missing amount would produce Infinity.
    if (!UNITS.includes(unit) || !amount || amount <= 0 ||
        calories === null || calories < 0 || protein === null || protein < 0) {
      return res.status(422).json({ error: "Could not find that — try a more specific name." });
    }

    return res.status(200).json({ unit, amount, calories, protein });
  } catch (err) {
    console.error("[lookup-nutrition]", err);
    const status = err?.status === 429 ? 429 : 502;
    const message = status === 429
      ? "Too many lookups just now — wait a moment and try again."
      : "The lookup service is unavailable. Enter the numbers by hand.";
    return res.status(status).json({ error: message });
  }
}
