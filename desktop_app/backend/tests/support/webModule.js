"use strict";

const os = require("node:os");
const path = require("node:path");

const web = path.join(__dirname, "..", "..", "..", "web");

// Loads a file of the interface (JSX included) in Node, as Vite would.
async function loadWeb(t, file, alias = {}) {
  const { createServer } = await import("vite");
  const vite = await createServer({
    root: web, configFile: false, logLevel: "silent", appType: "custom", cacheDir: path.join(os.tmpdir(), "cortex-vite"),
    server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true }, resolve: { alias },
  });
  t.after(() => vite.close());
  return vite.ssrLoadModule(file);
}

module.exports = { loadWeb, web };
