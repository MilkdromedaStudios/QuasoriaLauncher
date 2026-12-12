/* Shared state + catalog helpers for the launcher and the player. */
(() => {
  "use strict";
  const CAT = window.QUASORIA_CATALOG || { entries: [], sources: [] };
  // games opened live from their own Pages site instead of a stored copy (data/linked.js)
  const LINKED = window.QUASORIA_LINKED || { entries: [], sources: [] };
  const stored = new Set(CAT.entries.map((e) => e.id));
  CAT.sources = [...CAT.sources, ...LINKED.sources];
  CAT.entries = [...LINKED.entries.filter((e) => !stored.has(e.id)), ...CAT.entries];
  const byId = new Map(CAT.entries.map((e) => [e.id, e]));
  const sourceById = new Map(CAT.sources.map((s) => [s.id, s]));

  const ls = {
    get(k, d = null) {
      try {
        const v = localStorage.getItem("quasoria:" + k);
        return v == null ? d : JSON.parse(v);
      } catch {
        return d;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem("quasoria:" + k, JSON.stringify(v));
      } catch {}
    },
  };

  // Every build is stored once, in builds/<id>/, with a single runtime.
  const runtimesOf = (e) => [e.rt];
  const preferredRuntime = (e) => e.rt;

  // On GitHub Pages the builds are spread over several sites on the same github.io origin
  // (see scripts/plan-shards.mjs): shard 0 is this site, shard n is the sibling "qb-<n>" site.
  // Served locally, everything is in builds/.
  const SHARDS = window.QUASORIA_SHARDS;
  const deployed = window.QUASORIA_DEPLOYED === true && !!SHARDS;
  function buildUrl(e) {
    // linked games: the sibling Pages site (same origin) when deployed, its full URL locally
    if (e.url) return e.url;
    if (e.site) return window.QUASORIA_DEPLOYED === true ? `../${e.site}/` : `https://${e.owner}.github.io/${e.site}/`;
    const n = deployed ? SHARDS.map[e.id] : 0;
    return n ? `../${SHARDS.sites[n]}/${e.path}` : e.path;
  }

  let _gc;
  function supportsWasmGC() {
    if (_gc !== undefined) return _gc;
    try {
      // (module (type (struct)))  - minimal module using the GC proposal
      _gc = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 3, 1, 95, 0]));
    } catch {
      _gc = false;
    }
    return _gc;
  }

  // Eaglercraft's WASM-GC runtime also needs JSPI (WebAssembly.Suspending):
  // on by default in Chrome/Edge 137+.
  const supportsJSPI = () => typeof WebAssembly === "object" && typeof WebAssembly.Suspending === "function";
  const wasmReady = () => supportsWasmGC() && supportsJSPI();

  // a game on its maker's own site is played there; everything else through play.html
  const playUrl = (e) => e.url || "play.html?id=" + encodeURIComponent(e.id);

  function fmtBytes(b) {
    if (!b) return "";
    if (b < 1024 * 1024) return Math.max(1, Math.round(b / 1024)) + " KB";
    if (b >= 1e9) return (b / 1024 / 1024 / 1024).toFixed(2) + " GB";
    return (b / 1024 / 1024).toFixed(b < 10 * 1024 * 1024 ? 1 : 0) + " MB";
  }


  /* recent + favorites */
  function pushRecent(id) {
    const list = ls.get("recent", []).filter((r) => r.id !== id);
    list.unshift({ id, at: Date.now() });
    ls.set("recent", list.slice(0, 12));
  }
  const recent = () => ls.get("recent", []).filter((r) => byId.has(r.id));
  const favs = () => new Set(ls.get("favs", []));
  function toggleFav(id) {
    const f = favs();
    f.has(id) ? f.delete(id) : f.add(id);
    ls.set("favs", [...f]);
    return f.has(id);
  }

  window.QStore = {
    CAT, byId, sourceById, ls, runtimesOf, preferredRuntime, supportsWasmGC, supportsJSPI, wasmReady, buildUrl,
    playUrl, fmtBytes, pushRecent, recent, favs, toggleFav,
  };
})();
