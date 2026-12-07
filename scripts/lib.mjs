import { readFileSync } from "node:fs";

/** Load a `window.NAME = {...}` data file (data/catalog.js, data/shards.js) in Node. */
export function loadJs(file, name) {
  const sandbox = {};
  new Function("window", readFileSync(file, "utf8"))(sandbox);
  return sandbox[name];
}
