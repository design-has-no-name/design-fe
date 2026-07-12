#!/usr/bin/env node

import fs from "fs";
import path from "path";
import { spawn } from "child_process";
import { fileURLToPath } from "url";

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const noOpen = args.includes("--no-open");
const valueAfter = (flag, fallback) => {
  const index = args.indexOf(flag);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const apiPort = Number(valueAfter("--api-port", "4000"));
const uiPort = Number(valueAfter("--port", "5173"));
const pathArgument = args.find((item, index) => !item.startsWith("-") && args[index - 1] !== "--port" && args[index - 1] !== "--api-port");
const codebasePath = path.resolve(pathArgument || process.cwd());

if (!fs.existsSync(codebasePath) || !fs.statSync(codebasePath).isDirectory()) {
  console.error(`Codebase folder not found: ${codebasePath}`);
  process.exit(1);
}

const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const commonEnvironment = {
  ...process.env,
  CODEBASE_DEFAULT_PATH: codebasePath,
  HOST: "127.0.0.1",
};
const api = spawn(process.execPath, ["server.js"], {
  cwd: projectRoot,
  env: { ...commonEnvironment, PORT: String(apiPort) },
  stdio: "inherit",
});
const ui = spawn(npmCommand, ["run", "dev", "--", "--host", "127.0.0.1", "--port", String(uiPort)], {
  cwd: projectRoot,
  env: { ...commonEnvironment, VITE_CODEBASE_API_BASE: `http://127.0.0.1:${apiPort}` },
  stdio: "inherit",
});

let shuttingDown = false;
function stop(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  api.kill("SIGTERM");
  ui.kill("SIGTERM");
  setTimeout(() => process.exit(exitCode), 100).unref();
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => stop(0));
}
api.on("exit", (code) => { if (!shuttingDown) stop(code || 0); });
ui.on("exit", (code) => { if (!shuttingDown) stop(code || 0); });

async function waitForUi() {
  const url = `http://127.0.0.1:${uiPort}/`;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        console.log(`\nFunction Flow is ready: ${url}`);
        console.log(`Repository: ${codebasePath}\n`);
        if (!noOpen) {
          const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
          const openArgs = process.platform === "win32" ? ["/c", "start", "", url] : [url];
          const opener = spawn(command, openArgs, { detached: true, stdio: "ignore" });
          opener.on("error", () => console.log(`Open ${url} in your browser.`));
          opener.unref();
        }
        return;
      }
    } catch {
      // Vite is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  console.error("The UI did not become ready within 15 seconds.");
}

void waitForUi();
