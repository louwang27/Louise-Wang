// POST /api/sheets-push  ->  forwards day records to the user's Apps Script
//
// The browser could POST to Apps Script directly, but it can't read the reply:
// Apps Script answers with a redirect to a googleusercontent.com URL that sends
// no CORS headers, so the fetch fails even when the write succeeded. The
// original artifact worked around that with a no-cors "fire and hope" request
// and reported "sent, but not confirmed".
//
// Going through this function removes the problem entirely — server-to-server
// has no CORS — so a save can be confirmed, and a real error can be shown.
//
// Requires SUPABASE_URL and SUPABASE_ANON_KEY in the environment.

const SCRIPT_HOST = "script.google.com";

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
    return res.status(405).json({ ok: false, error: "Use POST." });
  }

  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token || !(await callerIsSignedIn(token))) {
    return res.status(401).json({ ok: false, error: "Sign in again, then retry." });
  }

  const { url, secret, days, ping } = req.body || {};

  // Only ever call Apps Script. Without this check the endpoint would be an
  // open proxy: anyone with an account could make the server fetch any URL.
  let target;
  try {
    target = new URL(String(url || ""));
  } catch {
    return res.status(400).json({ ok: false, error: "That doesn’t look like a web app URL." });
  }
  if (target.protocol !== "https:" || target.hostname !== SCRIPT_HOST) {
    return res.status(400).json({
      ok: false,
      error: "The URL has to be a script.google.com deployment ending in /exec.",
    });
  }

  try {
    const upstream = await fetch(target.toString(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: secret || "", ping: !!ping, days: days || [] }),
      redirect: "follow",
    });

    const text = await upstream.text();
    try {
      const json = JSON.parse(text);
      return res.status(200).json(json);
    } catch {
      // HTML instead of JSON almost always means a Google sign-in page, i.e.
      // the deployment isn't set to "Anyone".
      return res.status(200).json({
        ok: false,
        error: "Google returned a sign-in page. Redeploy with access set to “Anyone”.",
      });
    }
  } catch (err) {
    console.error("[sheets-push]", err);
    return res.status(502).json({ ok: false, error: "Could not reach the script — " + (err.message || "no response") });
  }
}
