# Daily Log

The calorie and protein tracker from the Claude artifact, running as a normal web app.

- **Vercel** serves the page and runs `/api/lookup-nutrition`. Every push to `main` redeploys, usually within a minute.
- **Supabase** provides the sign-in and the database, so your log follows you between phone and laptop.

## Files

| File | What it is |
| --- | --- |
| `index.html` | The tracker. Markup, styling, and logic are the artifact's, unchanged except where noted below. |
| `sync.js` | Sign-in and cross-device storage. Supplies the `store.get/set/list` the app already used. |
| `config.js` | Your Supabase URL and public key. |
| `api/lookup-nutrition.js` | Server-side proxy for the AI nutrition lookup. Holds the Anthropic key. |
| `schema.sql` | Run once in Supabase to create the table and its access rules. |

## What changed from the artifact

- **Storage.** The artifact used `window.storage`, which only exists inside Claude.ai. That's now Supabase behind the same async `store` interface, with a `localStorage` copy so the app still opens offline.
- **Google Sheets sync is gone**, replaced by real sync. The Sheets bridge only ever pushed — nothing read back — so it was a backup, not sync. JSON backup/restore is still there under **Backup**.
- **AI nutrition lookup is new**, and currently **off** — see `LOOKUP_ENABLED` in `config.js`. It needs an Anthropic API key, which needs an account outside `upenn.edu`, since Penn blocks new organizations on its domain. The code is all still here; set the flag to `true` once a key is in Vercel.
- **Spreadsheet export added.** Under **Backup**: **Download CSV** for Excel or Numbers, **Copy rows** to paste straight into Google Sheets. One row per item across every day, water included as its own rows.
- **Google Sheets autosync is back**, but routed through the backend rather than the browser. Apps Script replies with a redirect to a `googleusercontent.com` URL that carries no CORS headers, so a browser can't read the response even when the write succeeded — the artifact papered over this with a `no-cors` request and reported "sent, but not confirmed". `api/sheets-push.js` does it server-to-server, where CORS doesn't apply, so successes and failures are both real. It only ever calls `script.google.com`, so it can't be used as an open proxy.
- **`egg` added** to the unit list, per the spec.
- **Fitness tab added.** Exercise library, routines you start a session from, sets logged as weight × reps with the previous session shown inline, manually logged runs with calculated pace, and a month calendar marking lift days and run days. Stored under `workout:<date>`; every workout is held in memory so the calendar and the "last time" line can render synchronously.
- **Water tracking added.** One-tap 500 ml and 1000 ml buttons plus a custom amount, its own daily target, and undo. Stored under `water:<date>` keys so existing day records keep their shape.

## Setup

Steps 1 and 2 mean creating accounts and entering passwords, so they're yours to do. Everything after is mechanical.

### 1. Supabase

1. Create a free project at [supabase.com](https://supabase.com).
2. **SQL Editor → New query**, paste all of `schema.sql`, run it.
3. **Project Settings → Data API** for the URL, **API Keys** for the `anon` key. Put both in `config.js`.
4. **Authentication → Users → Add user → Create new user.** Enter your email and a password, and tick **Auto Confirm User**. That's the account you sign in with.

The anon key is public by design and safe to commit — it only grants what the row-level rules in `schema.sql` allow, which is "rows belonging to whoever is signed in". The **service_role** key must never go in this repo.

Sign-in is email and password, not a magic link. Magic links depend on the project's Site URL being right, expire, are single-use, and the built-in mailer only sends a couple of messages an hour on the free tier — four separate ways to be locked out of your own tracker. Nothing here sends email, so none of that applies. Adding users is a dashboard action; there's no self-serve sign-up, which is fine for a personal tracker.

### 2. Vercel

1. Push this folder to a GitHub repo.
2. Import it at [vercel.com](https://vercel.com). No build command, no framework preset — it's a static page plus one function.
3. **Settings → Environment Variables**, add all three:
   - `ANTHROPIC_API_KEY` — from [console.anthropic.com](https://console.anthropic.com)
   - `SUPABASE_URL` — same value as `config.js`
   - `SUPABASE_ANON_KEY` — same value as `config.js`
4. Redeploy so the variables take effect, then add the URL to Supabase's redirect list.

Without `ANTHROPIC_API_KEY` everything works except the lookup button, which reports that it isn't configured.

## Making changes

Edit `index.html` on github.com (pencil icon) and commit — Vercel redeploys on its own. Or locally:

```bash
git add -A && git commit -m "Describe the change" && git push
```

## Notes and limits

- **Simultaneous offline edits collide.** Sync compares timestamps and takes the newer whole snapshot. Log on your phone in airplane mode and on your laptop at once, and the one that reconnects second wins outright; the app says so when it happens. Fine for one person on one device at a time — not a general merge.
- **Signing out wipes this device's copy** on purpose, so a shared computer doesn't leak your log. The data stays in Supabase.
- **The lookup endpoint requires a signed-in caller.** It's a public URL, so without that check anyone who found it could run up your Anthropic bill.
- **Lookup reads real pages.** It searches for the product, then fetches the actual page and reads the nutrition panel off it, rather than trusting a search snippet — snippets routinely show the wrong serving size or a different flavour. You get up to four candidates with the source domain shown, and pick the one you had. Everything stays editable before you save.
- The model is `claude-sonnet-5` at medium effort — the spec asked for the latest Sonnet. Tools are `web_search_20260209` and `web_fetch_20260209`; the spec's `web_search_20250305` is the older variant. `web_fetch` can only retrieve URLs already in the conversation, so search supplies it the targets.
