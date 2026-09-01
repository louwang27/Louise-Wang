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

const SYSTEM = `You find the nutrition label for a specific food or drink product by
reading the actual page it is published on.

Work in this order, every time:
1. Search the web for the product's nutrition facts. Prefer the manufacturer's
   own site, the retailer selling that exact item, or USDA FoodData Central.
2. Fetch the most promising page and read the nutrition panel off it. Do not
   answer from the search snippet alone — snippets routinely show the wrong
   serving size or a different flavour of the same product.
3. If that page turns out not to carry a nutrition panel, fetch another.

Read the values for the serving size the label itself states. Do not convert or
recalculate to a rounder number — report the label's own serving and its own
figures, and let the app do any rescaling.

Return up to 4 candidates, best match first, so the person can pick the one they
actually ate. Give genuinely different options — different brands, flavours, or
preparations — not the same product repeated at different serving sizes. If only
one real match exists, return just that one.

Reply with raw JSON and nothing else. No prose, no markdown fences:
{"results": [
  {"name": "<specific product name, incl. brand>", "unit": "<one of: ${UNITS.join(", ")}>",
   "amount": <number>, "calories": <number>, "protein": <number>, "source": "<the page's domain>"}
]}

"amount" is the serving the calories and protein describe, so a label reading
"per 100g, 165 cal" is {"unit":"g","amount":100,"calories":165,...}. "protein"
is grams. "source" is just the domain you read it from, e.g. "fage.eu" or
"usda.gov". "name" should be specific enough to tell the options apart at a
glance — "Fage Total 0% plain" beats "Greek yogurt".

Pick the unit a person would naturally measure the item in: "g" for meat,
cheese, or yogurt; "ml" or "cup" for liquids; "piece", "slice", or "egg" for
countable things.

If you cannot find a real nutrition panel for anything matching the name, reply
with {"error":"not found"} rather than guessing from general knowledge.`;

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

// Returns a usable candidate, or null to drop it. Every field has to be sound
// because the client divides by amount to get a per-unit rate — a zero or
// missing amount would hand it Infinity.
function clean(r) {
  if (!r || typeof r !== "object") return null;

  const unit = String(r.unit || "").trim();
  const amount = num(r.amount);
  const calories = num(r.calories);
  const protein = num(r.protein);

  if (!UNITS.includes(unit) || !amount || amount <= 0) return null;
  if (calories === null || calories < 0) return null;
  if (protein === null || protein < 0) return null;

  const name = String(r.name || "").trim().slice(0, 80);
  if (!name) return null;

  // Shown so the number's provenance is visible. Strip to a bare hostname;
  // the model sometimes returns a full URL despite being asked for a domain.
  let source = String(r.source || "").trim();
  try {
    if (/^https?:\/\//i.test(source)) source = new URL(source).hostname;
  } catch { /* leave whatever it gave us */ }
  source = source.replace(/^www\./, "").slice(0, 60);

  return { name, unit, amount, calories, protein, source };
}

// Null when the caller checks out, otherwise a message naming the actual cause.
async function whyNotSignedIn(token) {
  const { SUPABASE_URL, SUPABASE_ANON_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    return "The server is missing SUPABASE_URL / SUPABASE_ANON_KEY. Add them in Vercel’s environment variables, then redeploy.";
  }
  if (!token) return "You’re not signed in on this device.";
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
    });
    if (r.ok) return null;
    if (r.status === 401 || r.status === 403) {
      return "Your session has expired — sign out and back in, then retry.";
    }
    return "Supabase rejected the check (" + r.status + ").";
  } catch (err) {
    return "Could not reach Supabase from the server — " + (err.message || "no response");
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
  const problem = await whyNotSignedIn(token);
  if (problem) return res.status(401).json({ error: problem });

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
        // Reading a page and picking the right row off a nutrition panel takes
        // more deliberation than a snippet lookup did, so not "low" here.
        output_config: { effort: "medium" },
        system: SYSTEM,
        tools: [
          // Search finds candidate pages; fetch is what actually reads them.
          // web_fetch can only retrieve URLs already in the conversation, so
          // the two are needed together — search supplies fetch its targets.
          { type: "web_search_20260209", name: "web_search", max_uses: 4 },
          { type: "web_fetch_20260209", name: "web_fetch", max_uses: 4 },
        ],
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
    if (!parsed || parsed.error || !Array.isArray(parsed.results)) {
      return res.status(422).json({ error: "Could not find that — try a more specific name." });
    }

    const results = parsed.results.map(clean).filter(Boolean).slice(0, 4);
    if (!results.length) {
      return res.status(422).json({ error: "Could not find that — try a more specific name." });
    }

    return res.status(200).json({ results });
  } catch (err) {
    console.error("[lookup-nutrition]", err);
    const status = err?.status === 429 ? 429 : 502;
    const message = status === 429
      ? "Too many lookups just now — wait a moment and try again."
      : "The lookup service is unavailable. Enter the numbers by hand.";
    return res.status(status).json({ error: message });
  }
}
