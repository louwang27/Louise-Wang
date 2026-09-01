// Sign-in and cross-device storage for Daily Log.
//
// The tracker talks to an async key/value store (`store.get/set/list`) and
// knows nothing about the network. This file provides that store, backed by
// one row per user in Supabase, with a localStorage copy so the app still
// opens and works when the connection is down.
//
// Exposes:
//   Sync.ready    resolves with the signed-in user once data is loaded
//   Sync.store    the get/set/list the app uses
//   Sync.signOut()
//   Sync.onStatus(fn)   fn(kind, message) — kind is 'ok' | 'err' | 'idle'
//   Sync.onRemote(fn)   another device changed the data; re-read and re-render
//
// Conflict handling is last-write-wins over the whole blob. Two devices edited
// at the same time while offline will not merge — the one that reconnects
// second wins outright. Fine for one person moving between phone and laptop.

(function () {
  "use strict";

  var TABLE = "tracker_state";
  var PUSH_DELAY = 700;

  var client = null;
  var session = null;
  var data = {};          // the whole key/value space, mirrored locally
  var stamp = null;       // server updated_at of the last version we saw
  var dirty = false;      // local edits not yet accepted by the server
  var pushTimer = null;
  var statusFn = function () {};
  var remoteFn = function () {};

  var readyResolve;
  var ready = new Promise(function (r) { readyResolve = r; });

  // The first load reports its status before the app has subscribed, so keep
  // the latest one for Sync.status() to hand over on boot.
  var last = { kind: "idle", message: "Loading…" };
  function status(kind, message) {
    last = { kind: kind, message: message };
    statusFn(kind, message);
  }
  function clockTime() {
    return new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  /* ---------------- local mirror ---------------- */

  function cacheName() {
    return "dailylog:" + (session ? session.user.id : "anon");
  }
  function readCache() {
    try {
      var raw = localStorage.getItem(cacheName());
      if (!raw) return;
      var o = JSON.parse(raw);
      data = o.data || {};
      stamp = o.stamp || null;
      dirty = !!o.dirty;
    } catch (e) { /* corrupt cache is not worth crashing over */ }
  }
  function writeCache() {
    try {
      localStorage.setItem(cacheName(), JSON.stringify({ data: data, stamp: stamp, dirty: dirty }));
    } catch (e) { /* quota or private mode — the server copy still holds */ }
  }

  /* ---------------- the store the app uses ---------------- */

  var store = {
    get: function (k) { return Promise.resolve(k in data ? data[k] : null); },
    set: function (k, v) {
      data[k] = v;
      dirty = true;
      writeCache();
      schedulePush();
      return Promise.resolve();
    },
    list: function (prefix) {
      return Promise.resolve(Object.keys(data).filter(function (k) {
        return k.indexOf(prefix) === 0;
      }));
    },
  };

  /* ---------------- server ---------------- */

  function push() {
    clearTimeout(pushTimer);
    pushTimer = null;
    if (!session) return Promise.resolve();
    status("idle", "Saving…");
    return client
      .from(TABLE)
      .upsert({ user_id: session.user.id, state: data }, { onConflict: "user_id" })
      .select("updated_at")
      .single()
      .then(function (res) {
        if (res.error) throw res.error;
        // Read the stamp back rather than assuming ours: a trigger sets
        // updated_at server-side, and the realtime channel compares against it.
        stamp = res.data.updated_at;
        dirty = false;
        writeCache();
        status("ok", "Saved " + clockTime());
      })
      .catch(function (err) {
        console.error("[sync] push failed", err);
        status("err", "Saved on this device only — " + (err.message || "no connection"));
      });
  }

  function schedulePush() {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(push, PUSH_DELAY);
  }

  function hydrate() {
    return client
      .from(TABLE)
      .select("state, updated_at")
      .eq("user_id", session.user.id)
      .maybeSingle()
      .then(function (res) {
        if (res.error) throw res.error;
        var row = res.data;

        if (!row) {
          // Nothing saved for this account yet. Whatever is in this browser
          // becomes the starting point instead of being thrown away.
          return push();
        }
        if (stamp && row.updated_at === stamp) {
          // We already have this version. Send anything logged offline.
          if (dirty) return push();
          status("ok", "Up to date");
          return;
        }
        // Both sides moved. Documented behaviour is that the newer server copy
        // wins, so say so plainly rather than dropping the edits silently.
        var lostLocalEdits = dirty;
        data = row.state || {};
        stamp = row.updated_at;
        dirty = false;
        writeCache();
        status(
          lostLocalEdits ? "err" : "ok",
          lostLocalEdits
            ? "Unsaved changes on this device were replaced by a newer version from another device."
            : "Up to date"
        );
      });
  }

  function watchRemote() {
    client
      .channel("tracker_state")
      .on("postgres_changes", {
        event: "*",
        schema: "public",
        table: TABLE,
        filter: "user_id=eq." + session.user.id,
      }, function (payload) {
        var row = payload.new;
        if (!row || row.updated_at === stamp) return;   // our own write echoing back
        data = row.state || {};
        stamp = row.updated_at;
        dirty = false;
        writeCache();
        status("ok", "Updated from another device");
        remoteFn();
      })
      .subscribe();
  }

  // A pending debounce would be lost if the tab closes first.
  window.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden" && pushTimer) push();
  });

  /* ---------------- sign-in ---------------- */

  function signInScreen(message) {
    if (document.getElementById("sync-login")) return;
    var overlay = document.createElement("div");
    overlay.id = "sync-login";
    overlay.innerHTML =
      '<div class="sync-card">' +
      "<h2>Daily Log</h2>" +
      "<p>Sign in and your log follows you to any device.</p>" +
      '<form id="sync-form">' +
      '<input id="sync-email" type="email" required placeholder="you@example.com" autocomplete="email">' +
      '<input id="sync-pass" type="password" required placeholder="Password" autocomplete="current-password">' +
      '<button type="submit">Sign in</button>' +
      "</form>" +
      '<p id="sync-msg">' + (message || "") + "</p>" +
      "</div>";
    document.body.appendChild(overlay);

    var form = document.getElementById("sync-form");
    var msg = document.getElementById("sync-msg");

    // Password rather than a magic link, deliberately. Magic links depend on
    // the project's Site URL, expire, are single-use, and are capped at a
    // couple of emails an hour on the free tier — four ways to be locked out
    // of your own tracker. A password has none of those failure modes.
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var button = form.querySelector("button");
      button.disabled = true;
      msg.className = "";
      msg.textContent = "Signing in…";
      client.auth
        .signInWithPassword({
          email: document.getElementById("sync-email").value.trim(),
          password: document.getElementById("sync-pass").value,
        })
        .then(function (res) {
          if (res.error) throw res.error;
          // onAuthStateChange takes it from here: removes this screen and loads.
        })
        .catch(function (err) {
          button.disabled = false;
          msg.className = "bad";
          msg.textContent = /invalid login/i.test(err.message || "")
            ? "That email and password don’t match an account."
            : err.message || "Could not sign in. Try again.";
        });
    });
  }

  /* ---------------- boot ---------------- */

  function fatal(message) {
    document.body.innerHTML =
      '<div class="wrap"><div class="empty" style="margin-top:60px">' +
      "<b>Not set up yet</b>" + message + "</div></div>";
  }

  // Published as soon as this file is parsed, which is before the app's inline
  // script calls boot(). Deferring it to DOMContentLoaded instead makes boot()
  // race ahead and die on `Sync is not defined`. On the fatal paths below
  // `ready` never resolves, so boot() waits quietly and the message stays up.
  window.Sync = {
    ready: ready,
    store: store,
    get client() { return client; },
    signOut: signOut,
    flush: push,
    onStatus: function (fn) { statusFn = fn; },
    status: function () { return last; },
    onRemote: function (fn) { remoteFn = fn; },
    email: function () { return session ? session.user.email : ""; },
  };

  function start() {
    if (!window.supabase || !window.supabase.createClient) {
      return fatal("The Supabase library did not load. Check the script tag in index.html.");
    }
    if (!window.SUPABASE_URL || String(window.SUPABASE_URL).indexOf("PASTE_") === 0) {
      return fatal("Add your project URL and anon key to config.js, then redeploy.");
    }

    client = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);

    client.auth.getSession().then(function (res) {
      session = res.data.session;
      if (session) begin(); else signInScreen();
    });

    client.auth.onAuthStateChange(function (event, next) {
      if (next && !session) {
        session = next;
        var el = document.getElementById("sync-login");
        if (el) el.remove();
        begin();
      }
    });
  }

  function begin() {
    readCache();
    hydrate()
      .catch(function (err) {
        console.error("[sync] initial load failed", err);
        status("err", "Offline — showing this device’s copy.");
      })
      .then(function () {
        watchRemote();
        readyResolve(session.user);
      });
  }

  function signOut() {
    // Drop the local copy too, so the next person to use this browser does not
    // open someone else's log. The server copy is untouched.
    try { localStorage.removeItem(cacheName()); } catch (e) {}
    data = {}; stamp = null; dirty = false;
    return client.auth.signOut().then(function () { window.location.reload(); });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
