#!/usr/bin/env node
/**
 * Builds the folder for ONE GitHub Pages site (one shard), ready to upload.
 *
 *   node scripts/assemble-site.mjs <shard> <outdir> [--link]   # assemble
 *   node scripts/assemble-site.mjs <shard> --paths             # print paths to check out
 *
 * Every site keeps the repo's layout (builds/<id>/, assets/vendor/), so the relative links
 * inside builds (e.g. ../../assets/vendor/eruda.js) work the same locally and on Pages.
 *
 *   shard 0  index.html, play.html, styles.css, js/, data/, assets/ + its builds
 *            data/deploy.js is rewritten so the launcher knows it's deployed
 *   shard n  assets/vendor/ + its builds + a tiny index.html that points to the launcher
 *
 * --link hardlinks files instead of copying (for local testing).
 */
import { cpSync, mkdirSync, rmSync, writeFileSync, existsSync, readdirSync, statSync, linkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadJs } from "./lib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const shard = Number(args[0]);
const shards = loadJs(join(ROOT, "data/shards.js"), "QUASORIA_SHARDS");
if (!Number.isInteger(shard) || shard < 0 || shard >= shards.sites.length) {
  console.error(`usage: assemble-site.mjs <0..${shards.sites.length - 1}> <outdir> | --paths`);
  process.exit(1);
}

const builds = Object.keys(shards.map).filter((id) => shards.map[id] === shard);
const rootFiles = shard === 0 ? ["index.html", "play.html", "styles.css"] : [];
const dirs = [...(shard === 0 ? ["js", "data", "assets"] : ["assets/vendor"]), ...builds.map((id) => `builds/${id}`)];
const paths = [...rootFiles, ...dirs];

if (args.includes("--paths")) {
  // directories for `git sparse-checkout add` (cone mode always includes root files)
  console.log(dirs.join("\n"));
  process.exit(0);
}

const out = args[1];
if (!out) throw new Error("missing <outdir>");
const link = args.includes("--link");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

function copy(src, dst) {
  const st = statSync(src);
  if (st.isDirectory()) {
    mkdirSync(dst, { recursive: true });
    for (const f of readdirSync(src)) {
      if (f.startsWith(".")) continue; // .source.json etc. stay in the repo
      copy(join(src, f), join(dst, f));
    }
  } else if (link) linkSync(src, dst);
  else cpSync(src, dst);
}

let bytes = 0;
for (const p of paths) {
  const src = join(ROOT, p);
  if (!existsSync(src)) throw new Error(`missing ${p} (is it checked out?)`);
  mkdirSync(dirname(join(out, p)), { recursive: true });
  copy(src, join(out, p));
}
const du = (d) => readdirSync(d).reduce((n, f) => { const s = statSync(join(d, f)); return n + (s.isDirectory() ? du(join(d, f)) : s.size); }, 0);

// replace (never write through) files that may be hardlinks into the repo when --link is used
const writeNew = (f, text) => {
  rmSync(f, { force: true });
  writeFileSync(f, text);
};
if (shard === 0) {
  writeNew(join(out, "data/deploy.js"), "/* Written by scripts/assemble-site.mjs for the GitHub Pages deploy. */\nwindow.QUASORIA_DEPLOYED = true;\n");
} else {
  writeNew(
    join(out, "index.html"),
    `<!doctype html><meta charset="utf-8"><title>Quasoria builds ${shard}</title>
<meta http-equiv="refresh" content="0; url=../${shards.home}/">
<p>This site stores part of the <a href="../${shards.home}/">Quasoria Launcher</a>'s game builds. Redirecting…</p>
`,
  );
}
writeNew(join(out, ".nojekyll"), "");
bytes = du(out);
console.log(`shard ${shard}: ${builds.length} builds, ${(bytes / 1e9).toFixed(3)} GB -> ${out}`);
if (bytes > 1e9) {
  console.error(`shard ${shard} is over GitHub Pages' 1 GB limit: run node scripts/plan-shards.mjs`);
  process.exit(1);
}
