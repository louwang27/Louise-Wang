// Cross-device sync for a localStorage-backed app.
//
// The tracker keeps its data in localStorage and knows nothing about the
// network. This layer sits underneath it: it signs the user in, pulls their
// saved state down before the app boots, and mirrors later writes back up.
//
// Load order matters. In the page:
//
//   <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
//   <script src="config.js"></script>
//   <script src="sync.js"></script>
//   ... then the app, started from Sync.ready ...
//
// Conflict handling is last-write-wins over the whole state blob, compared by
// the server's updated_at. That is fine for one person on several devices used
// one at a time. It is NOT fine for two devices edited simultaneously offline:
// whichever syncs second overwrites the other. Worth revisiting only if that
// turns out to happen in practice.

(function () {
  "use strict";

  var LAST_PULL_KEY = "__sync_last_pulled_at";
  var TABLE = "tracker_state";

  var client = null;
  var session = null;
  var pushTimer = null;
  var applyingRemote = false;

  var readyResolve;
  var ready = new Promise(function (r) { readyResolve = r; });

  // ---- which keys we mirror -------------------------------------------------

  function isSynced(key) {
    if (key === LAST_PULL_KEY) return false;
    if (key && key.indexOf("sb-") === 0) return false; // supabase's own session
    var list = window.SYNC_KEYS;
    return !list || list.indexOf(key) !== -1;
  }

  function snapshot() {
    var out = {};
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (isSynced(k)) out[k] = localStorage.getItem(k);
    }
    return out;
  }

  function restore(state) {
    applyingRemote = true;
    try {
      // Drop local keys the remote no longer has, so a deletion on one device
      // doesn't get resurrected by the next push from another.
      Object.keys(snapshot()).forEach(function (k) {
        if (!(k in state)) localStorage.removeItem(k);
      });
      Object.keys(state).forEach(function (k) {
        if (isSynced(k)) localStorage.setItem(k, state[k]);
      });
    } finally {
      applyingRemote = false;
    }
  }

  // ---- talking to the server ------------------------------------------------

  function pull() {
    return client
      .from(TABLE)
      .select("state, updated_at")
      .eq("user_id", session.user.id)
      .maybeSingle()
      .then(function (res) {
        if (res.error) throw res.error;
        return res.data;
      });
  }

  function push() {
    var payload = {
      user_id: session.user.id,
      state: snapshot(),
      updated_at: new Date().toISOString(),
    };
    return client
      .from(TABLE)
      .upsert(payload, { onConflict: "user_id" })
      .then(function (res) {
        if (res.error) {
          status("Sync failed — changes are saved on this device only.", true);
          console.error("[sync] push failed", res.error);
          return;
        }
        localStorage.setItem(LAST_PULL_KEY, payload.updated_at);
        status("Synced");
      });
  }

  function schedulePush() {
    if (applyingRemote) return;
    clearTimeout(pushTimer);
    status("Saving…");
    pushTimer = setTimeout(push, 800);
  }

  // Writes go through localStorage, so that is where we listen. Wrapping the
  // methods catches this tab; the "storage" event catches other tabs.
  function watchLocalStorage() {
    ["setItem", "removeItem", "clear"].forEach(function (name) {
      var original = localStorage[name].bind(localStorage);
      localStorage[name] = function () {
        var result = original.apply(null, arguments);
        var key = name === "clear" ? null : arguments[0];
        if (name === "clear" || isSynced(key)) schedulePush();
        return result;
      };
    });
    window.addEventListener("storage", function (e) {
      if (isSynced(e.key)) schedulePush();
    });
  }

  // Another device changed the row — take its version and let the app redraw.
  function subscribeToRemoteChanges() {
    client
      .channel("tracker_state_changes")
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: TABLE,
          filter: "user_id=eq." + session.user.id,
        },
        function (payload) {
          var row = payload.new;
          if (!row || row.updated_at === localStorage.getItem(LAST_PULL_KEY)) return;
          restore(row.state || {});
          localStorage.setItem(LAST_PULL_KEY, row.updated_at);
          status("Updated from another device");
          window.dispatchEvent(new CustomEvent("sync:remote-update"));
        }
      )
      .subscribe();
  }

  // ---- first load -----------------------------------------------------------

  function hydrate() {
    return pull().then(function (row) {
      if (!row) {
        // First time on this account: whatever is already in this browser
        // becomes the starting point rather than being wiped.
        return push();
      }
      var localStamp = localStorage.getItem(LAST_PULL_KEY);
      var remoteIsNewer = !localStamp || row.updated_at > localStamp;
      if (remoteIsNewer) {
        restore(row.state || {});
        localStorage.setItem(LAST_PULL_KEY, row.updated_at);
      } else {
        return push();
      }
    });
  }

  // ---- sign-in UI -----------------------------------------------------------

  function status(text, isError) {
    var el = document.getElementById("sync-status");
    if (!el) return;
    el.textContent = text;
    el.style.color = isError ? "#b91c1c" : "";
    el.style.opacity = "1";
    clearTimeout(status._t);
    if (!isError) {
      status._t = setTimeout(function () { el.style.opacity = "0.45"; }, 1600);
    }
  }

  function signInScreen() {
    var overlay = document.createElement("div");
    overlay.id = "sync-login";
    overlay.innerHTML = [
      '<div class="sync-card">',
      "  <h2>Sign in to sync</h2>",
      "  <p>Your log follows you to any device you sign in on.</p>",
      '  <form id="sync-form">',
      '    <input id="sync-email" type="email" required placeholder="you@example.com" autocomplete="email">',
      '    <button type="submit">Email me a sign-in link</button>',
      "  </form>",
      '  <p id="sync-msg"></p>',
      "</div>",
    ].join("");

    var style = document.createElement("style");
    style.textContent = [
      "#sync-login{position:fixed;inset:0;z-index:99999;display:flex;align-items:center;",
      "justify-content:center;background:#faf9f7;font-family:system-ui,-apple-system,sans-serif;padding:24px}",
      ".sync-card{max-width:360px;width:100%;text-align:center}",
      ".sync-card h2{margin:0 0 8px;font-size:22px;color:#1f1f1f}",
      ".sync-card p{margin:0 0 20px;color:#6b6b6b;font-size:14px;line-height:1.5}",
      "#sync-form{display:flex;flex-direction:column;gap:10px}",
      "#sync-email{padding:11px 13px;border:1px solid #d8d5d0;border-radius:8px;font-size:15px}",
      "#sync-email:focus{outline:2px solid #c96442;outline-offset:-1px;border-color:transparent}",
      "#sync-form button{padding:11px;border:0;border-radius:8px;background:#c96442;color:#fff;",
      "font-size:15px;font-weight:500;cursor:pointer}",
      "#sync-form button:disabled{opacity:.55;cursor:default}",
      "#sync-msg{margin:14px 0 0;font-size:13px;min-height:1em}",
    ].join("");

    document.head.appendChild(style);
    document.body.appendChild(overlay);

    var form = document.getElementById("sync-form");
    var msg = document.getElementById("sync-msg");

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var email = document.getElementById("sync-email").value.trim();
      var button = form.querySelector("button");
      button.disabled = true;
      msg.textContent = "Sending…";
      client.auth
        .signInWithOtp({
          email: email,
          options: { emailRedirectTo: window.location.href.split("#")[0] },
        })
        .then(function (res) {
          if (res.error) throw res.error;
          msg.style.color = "#4b7f52";
          msg.textContent = "Check your email for the link.";
        })
        .catch(function (err) {
          button.disabled = false;
          msg.style.color = "#b91c1c";
          msg.textContent = err.message || "Could not send the link.";
        });
    });
  }

  function removeSignInScreen() {
    var el = document.getElementById("sync-login");
    if (el) el.remove();
  }

  // ---- boot -----------------------------------------------------------------

  function fatal(message) {
    document.body.innerHTML =
      '<div style="font-family:system-ui,sans-serif;padding:40px;max-width:520px;' +
      'margin:0 auto;color:#1f1f1f;line-height:1.6">' +
      "<h2>Sync isn’t configured</h2><p>" +
      message +
      "</p></div>";
  }

  function start() {
    if (!window.supabase || !window.supabase.createClient) {
      return fatal("The Supabase library didn’t load. Check the CDN script tag in index.html.");
    }
    if (!window.SUPABASE_URL || window.SUPABASE_URL.indexOf("PASTE_") === 0) {
      return fatal("Add your project URL and anon key to <code>config.js</code>.");
    }

    client = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);
    window.Sync = { ready: ready, client: client, signOut: signOut, push: push };

    client.auth.getSession().then(function (res) {
      session = res.data.session;
      if (!session) signInScreen();
      else begin();
    });

    client.auth.onAuthStateChange(function (event, next) {
      if (next && !session) {
        session = next;
        removeSignInScreen();
        begin();
      } else if (!next) {
        session = null;
        window.location.reload();
      }
    });
  }

  function begin() {
    hydrate()
      .catch(function (err) {
        console.error("[sync] initial pull failed", err);
        status("Offline — using this device’s data.", true);
      })
      .then(function () {
        watchLocalStorage();
        subscribeToRemoteChanges();
        readyResolve(session.user);
      });
  }

  function signOut() {
    // Clear the local mirror so the next person to sign in on this device
    // doesn't inherit the previous account's entries.
    Object.keys(snapshot()).forEach(function (k) { localStorage.removeItem(k); });
    localStorage.removeItem(LAST_PULL_KEY);
    return client.auth.signOut();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
