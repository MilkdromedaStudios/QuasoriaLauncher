# Quasoria Launcher

> This repository is a fork of [QuasoriaClient/QuasoriaLauncher](https://github.com/QuasoriaClient/QuasoriaLauncher), the launcher by Quasoria Client's author, with MilkdromedaStudios' changes on top. Quasoria Client itself lives at [QuasoriaClient/Quasoria-Client](https://github.com/QuasoriaClient/Quasoria-Client).

A launcher website for every Eaglercraft build in the known universe. It merges five community archives into one catalog with no duplicates, and **keeps exactly one copy of every build inside this repository** (`builds/`). There are no mirrors, and nothing is fetched from other sites when you play.

**171 unique builds · 4.49 GB stored · 5 archives merged.** The catalog runs from Pre-Classic `rd-131655` through Classic, Indev, Alpha, Beta and Release 1.0–1.21.11 up to 26.3, plus 83 clients, 16 Forge/modpack builds and a few oddities.

## Sources

| Archive | Builds kept from it |
| --- | --- |
| [XENOTECH-X/GX-Launcher](https://github.com/XENOTECH-X/GX-Launcher) (GX Launcher) | 61 |
| [GX-Launcher-V1/GX-Launcher-V1.github.io](https://github.com/GX-Launcher-V1/GX-Launcher-V1.github.io) | 6 |
| [TheCookeringYT/Play](https://github.com/TheCookeringYT/Play) | 33 |
| [UserArham/version](https://github.com/UserArham/version) | 11 |
| [MilkdromedaStudios/all-of-eaglercraft](https://github.com/MilkdromedaStudios/all-of-eaglercraft) | 60 |

### How deduplication works

`scripts/build-catalog.mjs` reads every repo's file tree from the GitHub API. It then turns each filename into a normalized identity: *era + version + client name*, plus the runtime (JS or WASM). Some examples:

- `Eaglercraft_Beta_1.4_01.html`, `Eaglercraft Beta 1.4.html` and GX's `beta-1.4/` all become **Beta 1.4**.
- `Classic 0.24_3-JS.html` and `classic-0.0.24a-03-wasm/` both become **Classic 0.0.24a_03** (once as JS, once as WASM).
- `EaglercraftX 1.8 EN/Intl/WASM`, `Eaglercraft-1.8.8.html` and so on all become **1.8.8**.
- When several archives contain byte-identical files (same git SHA), they share one runtime, even if a filename says otherwise.

Each identity becomes **one card**. The script has a small override table for filenames the rules can't parse. It writes a temporary archive index to your OS temp directory (never into the repo), which feeds the next step.

### How builds are kept

`scripts/vendor-builds.mjs` picks **one copy per card**: a JavaScript build when one exists (it runs in every browser), otherwise the smallest file. It then copies that build into `builds/<id>/`:

- Single-file builds are saved as `builds/<id>/index.html`.
- Multi-file builds (GX folders with `classes.js`, `assets.epk`, `.wasm` and so on) are copied whole.
- `builds/<id>/.source.json` records which repo and path each copy came from.
- Files are pulled with partial git clones that fetch only the needed blobs. Every file was checked byte-for-byte against GitHub's tree sizes.
- A few builds had analytics beacons or a CDN-hosted debug console. Those `<script>` tags are stripped, or pointed at `assets/vendor/`, so no build calls out to another host. The `PATCHES` list in the script shows exactly what was changed.
- The runtime label comes from each build's own `<title>` (for example "... WASM-GC"), because archive file names are not always right.

It then writes `data/catalog.js`, which lists only the local copies: one path per build, with no alternates.

```sh
GITHUB_TOKEN=$(gh auth token) node scripts/build-catalog.mjs --dump   # 1. merge the archives -> temp index
node scripts/vendor-builds.mjs --plan                                 # 2a. preview what will be kept
node scripts/vendor-builds.mjs                                        # 2b. download anything missing -> builds/, data/catalog.js
node scripts/vendor-builds.mjs --catalog                              # offline: rebuild data/catalog.js from builds/
```

GitHub's 100 MB per-file limit is never hit: the largest kept file is Chromium Client 26.2 at 100,391,663 bytes, which is under GitHub's 104,857,600-byte cap.

## How playing works (`play.html`)

- The player opens `builds/<id>/` in an iframe on the same origin as the launcher. Worlds and settings are saved in this site's storage.
- WASM-GC builds need **Chrome or Edge 137+** (WebAssembly GC + JSPI). The launcher detects this and warns on older browsers. JS builds run anywhere.
- The top bar hides itself while you play. It has reload, fullscreen and open-in-new-tab controls.

## The cosmos

Quasoria is a play on *quasar*, so the whole site is set in space:

- **`js/cosmos.js`**: a full-screen canvas with a live quasar behind the hero. It has a white-hot core, a photon ring, a tilted accretion disk of about 1,100 orbiting particles (Keplerian speeds with Doppler beaming), and twin relativistic jets with travelling knots. Around it are drifting, breathing domain-warped nebula clouds, a three-layer parallax starfield with twinkle and diffraction spikes, and the occasional shooting star. It reacts to the mouse and to scrolling, pauses in background tabs, and respects `prefers-reduced-motion`.
- **`js/thumbs.js`**: every era is a different cosmic object, and each card's art is generated from its ID:

| Sector | Era | Object |
| --- | --- | --- |
| Quasars | Modern 26.x | quasar with jets |
| Spiral Galaxies | Release | spiral galaxy |
| Binary Stars | Beta | binary pair with mass transfer |
| Red Giants | Alpha | red giant |
| Protostars | Indev · Infdev | protostar with bipolar outflow |
| Nebulae | Classic | emission nebula |
| Singularities | Pre-Classic | black hole with lensed disk |
| Constellations | Clients | constellation |
| Supernovae | Forge & modpacks | supernova remnant |
| Comets | Oddities | comet |

## Features

- Sector sidebar, search (press `/`), a WASM/JS filter, sorting (timeline, A–Z, smallest first), and 48 cards per page with "Show more"
- A detail sheet for each build showing its runtime, stored size and the archive it was kept from, plus a share link (`#b/<id>`)
- Favorites, a "recent transmissions" rail, and a "Continue" button (stored in localStorage)
- Self-hosted fonts (`assets/fonts/`, from @fontsource), so the site makes no outside requests
- Deployable to GitHub Pages with GitHub Actions, split over 5 same-origin sites (see below)
- No build step: plain HTML, CSS and JS

## Run locally

```sh
python3 -m http.server 8080
```

Then open http://localhost:8080. Use a server rather than opening the file directly, because some builds load their `classes.js` and `assets.epk` with requests that browsers block on `file://`.

Cloning the repo downloads every build (about 4.5 GB).

## Deploy to GitHub Pages (via GitHub Actions)

GitHub Pages publishes **at most 1 GB per site**, even when Actions deploys it, and the builds total 4.49 GB. So the deployed launcher is split over **5 Pages sites on the same origin**:

| Site | Repo | Serves |
| --- | --- | --- |
| `https://milkdromedastudios.github.io/QuasoriaLauncher/` | this repo | the launcher + 66 builds (0.70 GB) |
| `https://milkdromedastudios.github.io/qb-1/` | `MilkdromedaStudios/qb-1` | 16 builds (0.94 GB) |
| `https://milkdromedastudios.github.io/qb-2/` | `MilkdromedaStudios/qb-2` | 27 builds (0.95 GB) |
| `https://milkdromedastudios.github.io/qb-3/` | `MilkdromedaStudios/qb-3` | 20 builds (0.95 GB) |
| `https://milkdromedastudios.github.io/qb-4/` | `MilkdromedaStudios/qb-4` | 42 builds (0.95 GB) |

Because every site is under `milkdromedastudios.github.io`, the browser treats them as **one origin**. Games still load from your own site, nothing is fetched from anywhere else, and saved worlds and settings are shared no matter which site a build lives on.

- **The builds are stored only in this repo.** The `qb-*` repos hold nothing but a small `deploy.yml` (from `deploy/shard-workflow.yml`).
- **`data/shards.js`** says which site serves each build. It is made by `node scripts/plan-shards.mjs`. Assignments are sticky, so a build never changes URL. New builds fill whichever site has room, and a new `qb-N` site is opened only when all are full.
- **`.github/workflows/pages.yml`** is a reusable workflow that deploys one site. It does a partial, sparse checkout of just that site's folders, runs `scripts/assemble-site.mjs`, and publishes with `actions/deploy-pages`.
- **`.github/workflows/deploy.yml`** deploys the launcher on every push to `main`. Each `qb-N` repo's `deploy.yml` deploys its builds weekly, or whenever you run it.
- On the deployed launcher, `data/deploy.js` is set to `true`, so `js/store.js` links each game to `../qb-N/builds/<id>/`. Locally it stays `false`, and everything loads from `builds/`.

### One-time setup

1. Merge this branch into `main`. The deploy workflows run from `main`.
2. **Enable Actions.** This repo is a fork, and GitHub leaves workflows off on forks until you turn them on: open the repo's **Actions** tab and click *I understand my workflows, go ahead and enable them*.
3. Run, from a clone of this repo, with `gh` logged in as an account that can create repos in MilkdromedaStudios:

   ```sh
   scripts/setup-pages.sh
   ```

   This enables Pages (source: GitHub Actions) on this repo, creates `qb-1` to `qb-4` with their workflow, enables Pages on each, and starts all 5 deploys. It is safe to re-run. It works out the repo from `git remote origin`; set `SOURCE=<owner>/<repo>` to override.

   If you only want the launcher itself first, set **Settings → Pages → Source** to **GitHub Actions** and run the *Deploy to GitHub Pages* workflow. The builds served by the `qb-*` sites won't load until those sites exist.
4. Optional: add a repo secret **`SHARDS_TOKEN`**, a fine-grained token with *Actions: read and write* on the `qb-*` repos. With it, every launcher deploy also redeploys the `qb-*` sites immediately instead of waiting for their weekly run.

After adding or refreshing builds, run `node scripts/plan-shards.mjs`, commit, and push. If the planner opens a new `qb-N` site, re-run `scripts/setup-pages.sh` to create it.

Limits to keep in mind: each site has a 10-minute deploy timeout and a *soft* 100 GB/month bandwidth limit. GitHub can also contact you if it thinks a site is putting too much load on Pages.

### Live-linked games (always the latest version)

Some games are not stored in `builds/` at all. They are listed in **`data/linked.js`** (hand-edited) and opened straight from their own GitHub Pages site on the same origin, so the launcher always plays whatever that site is serving now:

| Game | Opened from | Updates when |
| --- | --- | --- |
| Aerospace Client | `https://milkdromedastudios.github.io/Aerospace-Client/` ([repo](https://github.com/MilkdromedaStudios/Aerospace-Client)) | that repo's own *Build and deploy* workflow runs, on every push to its `main` |

Because the site is on the same `milkdromedastudios.github.io` origin, saved worlds and settings are shared with the other builds. Nothing needs redeploying here when it updates. Served locally, the launcher opens the full `https://…github.io/…` URL instead. To link another game, add a source and an entry to `data/linked.js` with its `owner` and Pages `site` (repo) name. Linked games are not counted by `scripts/plan-shards.mjs`, so they take no space on any shard.

### The Aerospace sector

Aerospace Client has its own **Aerospace** tab in the galaxy. Its card picture is drawn in code like every other card (`js/thumbs.js`): a rocket climbing out of a planet's atmosphere at orbital sunrise, with its exhaust trail, a parking orbit and a satellite, over a seeded nebula.

### The Client War

Below the hero, a face-off card features the war between **Aerospace Client** by MilkdromedaStudios (on 26.3) and the real **[Quasoria Client](https://github.com/QuasoriaClient/Quasoria-Client)** by QuasoriaClient (on 26.2). Quasoria Client is played on [its official site](https://quasoriaclient.github.io/Quasoria-Client/) and isn't stored here; both of its builds (Chromium base and Zeus base) are linked in the galaxy too (`data/linked.js`). The launcher takes no side. Both get the same space, the same facts and buttons (Launch and Details), and their own art: a rocket from Aerospace and a quasar from Quasoria. A glowing diagonal seam runs between them, and the sides are listed alphabetically. The art is drawn by `js/war.js` with the card artist from `js/thumbs.js`. It is painted once when the card nears the screen and repainted on resize, so it costs nothing per frame.

### Real-time GPU background

On the home page the sky starts light and gets better as the computer shows it can keep up:

1. `js/cosmos.js` draws the 2D sky straight away. It is cheap, so the page loads fast.
2. Once the page has loaded and the browser is idle, `js/cosmos-gl.js` builds the WebGL2 version. Its shaders compile in the background (`KHR_parallel_shader_compile`), so nothing freezes. Then it fades in over the 2D sky, which stops.
3. It starts on the lightest of 9 quality rungs: about a third of the resolution, short ray-tracing, few noise layers. About once a second, while frames keep pace (and, where the browser reports GPU time, while that leaves headroom), it climbs a rung. Detail fades in smoothly. The top rung is full resolution, a black hole ray-traced with up to 260 steps per pixel, and every nebula and star layer.
4. If frames run late it steps back down and stays below that rung for 15 s. If even the lightest rung is too slow, it switches back to the 2D sky.

`js/gl.js` holds the shared parts: the quality ladder, HDR rendering with bloom and ACES tone mapping, and the Schwarzschild black hole tracer. With reduced motion, the sky is one still frame at full quality. The play page keeps the 2D sky, so the GPU is left to the game. Add `?cosmosq=0` … `?cosmosq=8` to the URL to hold one rung, for testing.

**Which GPU is used is up to the browser and the operating system, not the page.** The page asks for the high-performance GPU, but on Windows laptops Chrome and Edge often stay on the integrated Intel chip. If the sky is drawn on Intel or software graphics and can't reach full quality, a small tip says how to switch:

- **Windows:** *Settings › System › Display › Graphics*, add or pick your browser, *Options › High performance*, then fully restart the browser. The NVIDIA Control Panel does the same (*Manage 3D settings › Program settings*, pick the browser, *High-performance NVIDIA processor*).
- **Chrome / Edge:** starting the browser with the `--force-high-performance-gpu` switch (add it to the shortcut's target) forces the discrete GPU on Windows.
- Check which GPU is in use at `chrome://gpu` (look for `GL_RENDERER`).

---

This is a fan-made launcher, not affiliated with Mojang or Microsoft. All builds belong to their respective authors and archive maintainers.
