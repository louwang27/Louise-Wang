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

// The AI nutrition lookup is off. It needs an Anthropic API key set as
// ANTHROPIC_API_KEY in Vercel, and that means an account outside upenn.edu,
// since Penn blocks new organizations on its domain.
//
// To switch it back on: create the key, add it in Vercel's environment
// variables, redeploy, and set this to true. The code for it is all still
// here — api/lookup-nutrition.js and the picker in index.html.
window.LOOKUP_ENABLED = false;

window.SUPABASE_URL = "https://zwysdkfsqvbhaxgfgcfm.supabase.co";
window.SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inp3eXNka2ZzcXZiaGF4Z2ZnY2ZtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODgyMzAxNTIsImV4cCI6MjEwMzgwNjE1Mn0.IvgftGNMcEPsOC5npelksXBvuN1S17EAhrqUvNjMJJE";
