const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  protocol,
  net,
  Menu,
  clipboard,
} = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const { pathToFileURL } = require("node:url");
let normalize, applyOperation;
const commands = require("../shared/commands.json");
const allowed = new Set(),
  assets = new Set(),
  contexts = new Map(),
  launches = new Map();
let library,
  queue = Promise.resolve(),
  grantQueue = Promise.resolve();
const markdown = (p) => /\.(md|markdown|mdown|mkd)$/i.test(p);
protocol.registerSchemesAsPrivileged([
  {
    scheme: "yamdv-asset",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);
function trusted(event) {
  const win = BrowserWindow.fromWebContents(event.sender);
  const url = event.senderFrame?.url || "";
  if (
    !win ||
    event.senderFrame !== event.sender.mainFrame ||
    !(
      url.startsWith(
        pathToFileURL(path.join(__dirname, "../dist/index.html")).href,
      ) ||
      (process.argv.includes("--dev") &&
        url.startsWith("http://127.0.0.1:5173/"))
    )
  )
    throw Error("Untrusted sender");
  return win;
}
async function atomic(name, data) {
  const dest = path.join(app.getPath("userData"), name);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.writeFile(dest + ".tmp", JSON.stringify(data));
  await fs.rename(dest + ".tmp", dest);
}
function saveGrants() {
  grantQueue = grantQueue
    .catch(() => {})
    .then(() => atomic("grants.json", [...allowed]));
  return grantQueue;
}
async function describe(p) {
  p = await fs.realpath(p);
  if (!markdown(p)) throw Error("Only Markdown files may be opened");
  allowed.add(p);
  assets.add(path.dirname(p));
  return { id: p, path: p, name: path.basename(p), relative: path.basename(p) };
}
async function scan(root, dir = root) {
  const result = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...(await scan(root, p)));
    else if (entry.isFile() && markdown(p))
      result.push({
        ...(await describe(p)),
        relative: path.relative(root, p).split(path.sep).join("/"),
      });
  }
  return result;
}
async function status(p) {
  if (typeof p !== "string" || !allowed.has(p)) return "permission";
  try {
    const canonical = await fs.realpath(p);
    if (canonical !== p) return "inaccessible";
    const stat = await fs.stat(p);
    if (!stat.isFile()) return "missing";
    await fs.access(p, fs.constants.R_OK);
    return "available";
  } catch (e) {
    return ["ENOENT", "ENOTDIR"].includes(e.code) ? "missing" : "inaccessible";
  }
}
// Paths passed on the command line (`yamdv .`, `yamdv notes.md`). Switches are
// ignored, and so is the app directory that `electron <app>` receives first
// when running from source.
function launchPaths(argv) {
  const paths = argv.slice(1).filter((arg) => arg && !arg.startsWith("-"));
  return app.isPackaged ? paths : paths.slice(1);
}
// Resolves a pending launch request into the same shapes the pickers return.
// The first folder wins; otherwise all Markdown files open as tabs.
async function resolveLaunch({ paths, cwd }) {
  const files = [],
    errors = [];
  for (const arg of paths) {
    const p = path.resolve(cwd, arg);
    let stat;
    try {
      stat = await fs.stat(p);
    } catch {
      errors.push(`${arg}: No such file or folder.`);
      continue;
    }
    try {
      if (stat.isDirectory()) {
        const root = await fs.realpath(p),
          result = { kind: "folder", name: path.basename(root) };
        result.files = await scan(root);
        await saveGrants();
        return { ...result, errors };
      }
      files.push(await describe(p));
    } catch (e) {
      errors.push(`${arg}: ${e.message}.`);
    }
  }
  if (files.length) await saveGrants();
  return { kind: "files", files: files.length ? files : null, errors };
}
function openLaunch(paths, cwd) {
  if (paths.length) createWindow({ paths, cwd });
  else createWindow();
}
// macOS delivers Finder "Open With", double-clicks, and `open -a YAMDV file`
// as open-file events, which can arrive before the first window exists.
let macOpened = [],
  macTimer,
  started = false;
app.on("open-file", (event, p) => {
  event.preventDefault();
  macOpened.push(p);
  if (!started) return;
  clearTimeout(macTimer);
  macTimer = setTimeout(() => {
    const paths = macOpened;
    macOpened = [];
    createWindow({ paths, cwd: process.cwd() });
  }, 100);
});
function command(id) {
  const win = BrowserWindow.getFocusedWindow();
  if (!win) return;
  if (id === "new-window") return createWindow();
  win.webContents.send("command", id);
}
function buildMenu() {
  const ctx =
    contexts.get(BrowserWindow.getFocusedWindow()?.webContents.id) || {};
  const template = [
    "File",
    "Edit",
    "View",
    "Navigate",
    "Workspace",
    "Help",
  ].map((group) => ({
    label: group,
    submenu: commands
      .filter((c) => c.group === group)
      .flatMap((c) =>
        [c.key, ...(c.aliases || [])]
          .filter((key, index) => index === 0 || !!key)
          .map((key, index) => ({
            label: c.label,
            enabled: !c.needs || !!ctx[c.needs],
            visible: index === 0,
            acceleratorWorksWhenHidden: true,
            accelerator:
              !c.scope &&
              !(
                process.platform !== "darwin" &&
                ctx.readerVim &&
                ["favorite", "search-active", "toggle-sidebar"].includes(c.id)
              )
                ? key
                    ?.replace("Mod", "CommandOrControl")
                    .replace("ArrowLeft", "Left")
                    .replace("ArrowRight", "Right")
                    .replace("ArrowUp", "Up")
                    .replace("ArrowDown", "Down")
                    .replace("Minus", "-")
                : undefined,
            click: () => command(c.id),
          })),
      ),
  }));
  template[1].submenu.unshift(
    { role: "undo" },
    { role: "redo" },
    { type: "separator" },
    { role: "cut" },
    { role: "copy" },
    { role: "paste" },
    { role: "selectAll" },
    { type: "separator" },
  );
  if (process.platform === "darwin")
    template.unshift({
      label: "YAMDV",
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { type: "separator" },
        { role: "quit" },
      ],
    });
  else template[0].submenu.push({ type: "separator" }, { role: "quit" });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
function createWindow(launch) {
  const win = new BrowserWindow({
    width: 1350,
    height: 880,
    minWidth: 720,
    minHeight: 480,
    title: "YAMDV",
    icon: path.join(__dirname, "../build/icon.png"),
    backgroundColor: "#1e1e1e",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.on("focus", buildMenu);
  const contentsId = win.webContents.id;
  if (launch) launches.set(contentsId, launch);
  win.on("closed", () => {
    contexts.delete(contentsId);
    launches.delete(contentsId);
  });
  win.webContents.on("zoom-changed", (e, direction) => {
    e.preventDefault();
    win.webContents.send(
      "command",
      direction === "in" ? "zoom-in" : "zoom-out",
    );
  });
  if (process.argv.includes("--dev")) win.loadURL("http://127.0.0.1:5173");
  else win.loadFile(path.join(__dirname, "../dist/index.html"));
  return win;
}
const profileArgument = process.argv.find((arg) =>
  arg.startsWith("--user-data-dir="),
);
if (profileArgument)
  app.setPath(
    "userData",
    path.resolve(profileArgument.slice("--user-data-dir=".length)),
  );
if (!app.requestSingleInstanceLock()) app.quit();
else
  app.on("second-instance", (_, argv, workingDirectory) =>
    app.whenReady().then(() => openLaunch(launchPaths(argv), workingDirectory)),
  );
app.whenReady().then(async () => {
  ({ normalize, applyOperation } = await import("../shared/library.mjs"));
  try {
    for (const p of JSON.parse(
      await fs.readFile(
        path.join(app.getPath("userData"), "grants.json"),
        "utf8",
      ),
    )) {
      if (typeof p === "string") {
        allowed.add(p);
        assets.add(path.dirname(p));
      }
    }
  } catch {}
  try {
    library = normalize(
      JSON.parse(
        await fs.readFile(
          path.join(app.getPath("userData"), "library.json"),
          "utf8",
        ),
      ),
    );
  } catch {
    library = normalize();
  }
  protocol.handle("yamdv-asset", async (request) => {
    try {
      const p = await fs.realpath(
        decodeURIComponent(new URL(request.url).pathname).replace(
          process.platform === "win32" ? /^\/(?=[A-Za-z]:)/ : /$^/,
          "",
        ),
      );
      if (
        ![...assets].some((root) => p.startsWith(root + path.sep)) ||
        !/\.(png|jpe?g|gif|webp|svg|avif)$/i.test(p)
      )
        return new Response("Forbidden", { status: 403 });
      return net.fetch(pathToFileURL(p).href);
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
  function handle(name, fn) {
    ipcMain.handle(name, (e, ...args) => {
      const win = trusted(e);
      return fn(win, ...args);
    });
  }
  handle("pick-files", async (win) => {
    const result = await dialog.showOpenDialog(win, {
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "Markdown", extensions: ["md", "markdown", "mdown", "mkd"] },
      ],
    });
    if (result.canceled) return null;
    const files = await Promise.all(result.filePaths.map(describe));
    await saveGrants();
    return files;
  });
  handle("pick-folder", async (win) => {
    const result = await dialog.showOpenDialog(win, {
      properties: ["openDirectory"],
    });
    if (result.canceled) return null;
    const root = await fs.realpath(result.filePaths[0]),
      files = await scan(root);
    await saveGrants();
    return { name: path.basename(root), files };
  });
  handle("dropped-file", async (_, p) => {
    const f = await describe(p);
    await saveGrants();
    return f;
  });
  handle("read-file", async (_, p) => {
    const state = await status(p);
    if (state !== "available")
      throw Error(
        state === "missing"
          ? "ENOENT: File is no longer available."
          : `Access ${state}. Reopen or relink the file.`,
      );
    return fs.readFile(p, "utf8");
  });
  handle("copy-text", (_, text) => {
    if (typeof text !== "string" || text.length > 10_000_000)
      throw Error("Clipboard text exceeds the 10 MB limit.");
    clipboard.writeText(text);
    return true;
  });
  handle("file-status", (_, p) => status(p));
  handle("external", (_, url) => {
    if (typeof url === "string" && /^https?:\/\//i.test(url))
      return shell.openExternal(url);
  });
  handle("launch-target", (win) => {
    const launch = launches.get(win.webContents.id);
    launches.delete(win.webContents.id);
    return launch ? resolveLaunch(launch) : null;
  });
  handle("new-window", () => {
    createWindow();
    return true;
  });
  handle("get-library", () => library);
  handle("mutate-library", (_, op) => {
    queue = queue
      .catch(() => {})
      .then(async () => {
        const next = applyOperation(library, op);
        await atomic("library.json", next);
        library = next;
        for (const win of BrowserWindow.getAllWindows())
          win.webContents.send("library", next);
        return next;
      });
    return queue;
  });
  handle("command-state", (win, ctx) => {
    contexts.set(win.webContents.id, ctx);
    buildMenu();
  });
  buildMenu();
  const startup = [...launchPaths(process.argv), ...macOpened];
  macOpened = [];
  started = true;
  openLaunch(startup, process.cwd());
  app.on("activate", () => {
    if (!BrowserWindow.getAllWindows().length) createWindow();
  });
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
