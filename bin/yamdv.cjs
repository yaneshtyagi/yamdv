#!/usr/bin/env node
// Command-line launcher for a source checkout of YAMDV.
// `npm link` (or `npm install -g .`) puts it on PATH as `yamdv`.
//   yamdv            open YAMDV
//   yamdv .          open the current folder
//   yamdv notes.md   open a Markdown file (several files open as tabs)
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const appDir = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help")) {
  console.log(
    "Usage: yamdv [path ...]\n\n" +
      "Open Markdown files or a folder in YAMDV.\n" +
      "  yamdv .          open the current folder\n" +
      "  yamdv notes.md   open a file",
  );
  process.exit(0);
}
if (!fs.existsSync(path.join(appDir, "dist", "index.html"))) {
  console.error(`yamdv: build the app first: (cd ${appDir} && npm run build)`);
  process.exit(1);
}
let electron;
try {
  electron = require(path.join(appDir, "node_modules", "electron"));
} catch {
  console.error(
    `yamdv: install dependencies first: (cd ${appDir} && npm install)`,
  );
  process.exit(1);
}
// Resolve relative paths here too, so they never depend on Electron's cwd.
const paths = args.map((arg) =>
  arg.startsWith("-") ? arg : path.resolve(process.cwd(), arg),
);
spawn(electron, [appDir, ...paths], {
  cwd: process.cwd(),
  detached: true,
  stdio: "ignore",
}).unref();
