# Calorie tracker

The tracker from the Claude artifact, hosted at a real URL and synced across devices.

- **GitHub Pages** serves the page. Every push to `main` redeploys it, usually within a minute.
- **Supabase** provides the sign-in and the database, so the log follows you between phone and laptop.

## Files

| File | What it is |
| --- | --- |
| `index.html` | The tracker itself. |
| `config.js` | Your Supabase URL and public key. |
| `sync.js` | Sign-in and cross-device sync. Sits underneath the app; the app itself still just reads and writes `localStorage`. |
| `schema.sql` | Run once in Supabase to create the table and its access rules. |

## Setup

Steps 1 and 2 involve creating accounts and entering passwords, so they're yours to do — I can't do those on your behalf. Everything after is mechanical and I can drive it.

### 1. Supabase

1. Create a free project at [supabase.com](https://supabase.com).
2. **SQL Editor → New query**, paste all of `schema.sql`, and run it.
3. **Project Settings → Data API** for the URL, **API Keys** for the `anon` key. Put both in `config.js`.
4. **Authentication → URL Configuration**: add your Pages URL (below) to *Redirect URLs*, or the emailed sign-in link will bounce you to the wrong place.

The anon key is public by design and is safe to commit — it only grants what the row-level rules in `schema.sql` allow, which is "rows belonging to whoever is signed in". The **service_role** key is the dangerous one; it must never go in this repo.

Supabase's built-in email sender is rate-limited to a handful of messages per hour. That's plenty for signing yourself in on a few devices, but if links stop arriving, that limit is the first thing to check.

### 2. GitHub

1. Create an empty repo (no README — this folder already has one).
2. Push this folder to it.
3. **Settings → Pages → Source: Deploy from a branch**, branch `main`, folder `/ (root)`.

Your URL will be `https://<username>.github.io/<repo>/`. Go back and add it to Supabase's redirect list.

A public repo means anyone can read the source. That's fine — the code has no secrets in it, and your entries live in Supabase behind your login, not in the repo.

## Making changes

Edit `index.html` on github.com (pencil icon) and commit. Pages redeploys on its own; reload the site a minute later. Or edit locally and:

```bash
git add -A && git commit -m "Describe the change" && git push
```

## Known limits

- **Simultaneous offline edits collide.** Sync compares timestamps and takes the newer whole snapshot. Log on your phone in airplane mode and on your laptop at the same time, and the one that reconnects second wins outright. Fine for one person on one device at a time; not a general merge.
- **Signing out wipes this device's copy** on purpose, so a shared computer doesn't leak entries to the next person. The data is still in Supabase.
