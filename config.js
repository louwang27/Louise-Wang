// Fill these in from your Supabase project:
//   Dashboard -> Project Settings -> Data API  (URL)
//   Dashboard -> Project Settings -> API Keys  (the "anon"/publishable key)
//
// Both values are meant to be public and ship in the page source. They are not
// secrets: the anon key only grants what Row Level Security allows, which is
// "rows belonging to the currently logged-in user" (see schema.sql).
//
// The service_role / secret key is a different thing entirely. Never put that
// one in this file or anywhere else in this repo.

window.SUPABASE_URL = "PASTE_YOUR_PROJECT_URL_HERE";
window.SUPABASE_ANON_KEY = "PASTE_YOUR_ANON_KEY_HERE";

// Which localStorage keys hold tracker data worth syncing. Leave as null to
// sync every key the page writes, or list them explicitly once we know what
// the tracker actually uses.
window.SYNC_KEYS = null;
