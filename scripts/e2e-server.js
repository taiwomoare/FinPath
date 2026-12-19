// Starts FinPath for Playwright on an isolated, throwaway database with news disabled,
// so end-to-end runs never touch your real data and never call external feeds.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const folder = mkdtempSync(join(tmpdir(), "finpath-e2e-"));
const port = process.env.E2E_PORT || "4199";

const env = {
  ...process.env,
  LOCAL_PASS: "true",
  GOOGLE_CLIENT_ID: "",
  GOOGLE_CLIENT_SECRET: "",
  SESSION_SECRET: "e2e-only-session-secret-0123456789abcdef",
  APP_BASE_URL: `http://localhost:${port}`,
  PORT: port,
  DB_PATH: join(folder, "e2e.sqlite"),
  NEWS_DISABLED: "1",
  NODE_ENV: "development",
};

const child = spawn(process.execPath, ["server.js"], { cwd: root, env, stdio: "inherit", shell: false });

function cleanup() {
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch {
    // The database may still be locked for a moment on Windows; the OS temp cleaner handles it.
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}
child.on("exit", (code) => {
  cleanup();
  process.exit(code ?? 0);
});
