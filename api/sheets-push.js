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

// Returns null when the caller checks out, or a message saying exactly which
// step failed. Collapsing these into one "sign in again" is what made this
// impossible to diagnose: a missing environment variable and an expired token
// looked identical from the app, and only one of them is fixed by signing in.
async function whyNotSignedIn(token) {
  const { SUPABASE_URL, SUPABASE_ANON_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    // Report the variable *names* the runtime can actually see (never values).
    // A near-miss like SUPBASE_URL or a trailing space shows up immediately
    // here, and an empty list means they landed on a different project or a
    // different environment than the one serving this request.
    const seen = Object.keys(process.env).filter((k) => /supa/i.test(k));
    return (
      "The server can’t see its Supabase settings. " +
      (seen.length
        ? "It does see: " + seen.join(", ") + ". Compare those against SUPABASE_URL and SUPABASE_ANON_KEY exactly."
        : "No variable with “supa” in the name is visible at all — check you added them to this project, ticked Production, and redeployed afterwards.")
    );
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
    return "Supabase rejected the check (" + r.status + "). Check the keys in Vercel match the project.";
  } catch (err) {
    return "Could not reach Supabase from the server — " + (err.message || "no response");
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Use POST." });
  }

  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const problem = await whyNotSignedIn(token);
  if (problem) return res.status(401).json({ ok: false, error: problem });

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
