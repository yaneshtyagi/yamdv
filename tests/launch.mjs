// Desktop check for command-line launches: `yamdv <folder>`, `yamdv <file>`,
// relative paths, and a second launch forwarded to the running instance.
import { _electron as electron, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
const fixture = await fs.mkdtemp(path.join(os.tmpdir(), "yamdv-launch-"));
const profile = path.join(fixture, "profile");
const docs = path.join(fixture, "docs");
await fs.mkdir(path.join(docs, "nested"), { recursive: true });
await fs.writeFile(path.join(docs, "Alpha.md"), "# Alpha\n\nFirst.");
await fs.writeFile(path.join(docs, "nested", "Beta.md"), "# Beta\n\nSecond.");
await fs.writeFile(path.join(fixture, "Gamma.md"), "# Gamma\n\nThird.");
const packaged = process.env.YAMDV_PACKAGED;
const appArgs = (...rest) => [
  ...(packaged ? [] : [path.resolve(".")]),
  `--user-data-dir=${profile}`,
  ...rest,
];
// Relative folder argument, resolved against the launching cwd.
const app = await electron.launch({
  executablePath: packaged || undefined,
  args: appArgs("docs"),
  cwd: fixture,
});
try {
  const page = await app.firstWindow();
  await expect(
    page.getByRole("heading", { name: "Alpha", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("docs", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Beta.md").first()).toBeVisible();
  // A second launch hands its arguments and cwd to the running instance.
  const second = spawn(
    packaged || (await import("electron")).default,
    [
      ...appArgs("Gamma.md", "missing.md"),
      // Chromium refuses to run as root (CI containers) with its sandbox.
      ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
    ],
    { cwd: fixture, stdio: "ignore" },
  );
  const secondExit = new Promise((resolve) => second.once("exit", resolve));
  const win = await app.waitForEvent("window");
  await expect(
    win.getByRole("heading", { name: "Gamma", exact: true }),
  ).toBeVisible();
  await expect(
    win.getByText(/missing\.md: No such file or folder/),
  ).toBeVisible();
  await secondExit;
  console.log("Launch checks passed.");
} finally {
  await app.close();
  await fs.rm(fixture, { recursive: true, force: true });
}
