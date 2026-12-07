/**
 * The whole tournament on your own machine, in one command.
 *
 * Boots a relay with throwaway data, builds the game pointed at it, serves
 * both, and prints the three URLs plus the admin token. Everything is
 * temporary: Ctrl-C and nothing is left behind.
 *
 * This exists because the interesting part is no longer the game — it is the
 * path from a stranger filling in a form to that person holding a PIN, and
 * that path crosses the signup page, the relay, the admin page and back. You
 * cannot judge it from a screenshot.
 *
 * Usage:  npm run demo
 */
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RELAY_PORT = Number(process.env.DEMO_RELAY_PORT ?? 8787);
const SITE_PORT = Number(process.env.DEMO_SITE_PORT ?? 4173);
const DATA_DIR = mkdtempSync(join(tmpdir(), "pks8golf-demo-"));
const ADMIN_TOKEN = randomBytes(8).toString("hex");

const RELAY = `http://127.0.0.1:${RELAY_PORT}`;
const SITE = `http://127.0.0.1:${SITE_PORT}`;

let relay, site;
const cleanup = () => {
  try { relay?.kill("SIGTERM"); } catch {}
  try { site?.close(); } catch {}
  try { rmSync(DATA_DIR, { recursive: true, force: true }); } catch {}
};
process.on("SIGINT", () => { console.log("\n\nstopped — nothing kept.\n"); cleanup(); process.exit(0); });
process.on("exit", cleanup);

console.log("building the game against the demo relay...");
execFileSync("npm", ["run", "build:server"], { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });
// VITE_RELAY_URL is baked in at build time, so the game has to be built for
// this relay specifically — it cannot be pointed at one afterwards.
execFileSync("npx", ["vite", "build", "--outDir", join(DATA_DIR, "site"), "--logLevel", "error"], {
  cwd: ROOT,
  env: { ...process.env, VITE_RELAY_URL: RELAY, VITE_SIGNUP_URL: `${SITE}/signup/` },
  stdio: ["ignore", "ignore", "inherit"],
});

relay = spawn(process.execPath, ["server/relay.mjs"], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(RELAY_PORT),
    DATA_DIR,
    SESSION_SECRET: randomBytes(32).toString("hex"),
    ADMIN_TOKEN,
    // No Square and no mainframe: the manual path, which is what there is to
    // try. No SMTP either, so the PIN comes back to the admin page instead of
    // being emailed — which is also the recovery path worth exercising.
    SQUARE_ACCESS_TOKEN: "", SQUARE_LOCATION_ID: "", AS400_URL: "",
    PAY_ETRANSFER_EMAIL: "tournament@example.com",
    PAY_PAYPAL_URL: "https://paypal.me/example/25",
    PAY_NOTE: "Put your Player ID in the message field.",
    TOURNAMENT_NAME: "Demo Tournament",
    ENTRY_FEE_CENTS: "2500", CURRENCY: "CAD",
    PLAY_URL: `${SITE}/play/`,
    // Otherwise five signups in ten minutes locks you out of your own demo.
    SIGNUP_LIMIT: "1000",
  },
  stdio: ["ignore", "inherit", "inherit"],
});

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".svg": "image/svg+xml", ".mp3": "audio/mpeg", ".ico": "image/x-icon" };

site = createServer((req, res) => {
  let file = join(DATA_DIR, "site", decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (file.endsWith("/")) file += "index.html";
  try {
    const body = readFileSync(file);
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch { res.writeHead(404).end("not found"); }
});

await new Promise((r) => site.listen(SITE_PORT, "0.0.0.0", r));
for (let i = 0; i < 100; i++) {
  try { await fetch(`${RELAY}/health`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
}

console.log(`
──────────────────────────────────────────────────────────────
  PKS8GOLF — demo tournament

  Game        ${SITE}/play/
  Sign up     ${SITE}/signup/
  Organiser   ${RELAY}/admin
  Admin token ${ADMIN_TOKEN}

  Try the whole path, which is the part worth judging:

   1. Sign up. You get a Player ID and how to pay — the ID is
      the payment reference, the only thing tying money in a
      bank account to an entry.
   2. Open the organiser's page and paste the token. The new
      player is waiting under Needs attention.
   3. Mark paid & send PIN. There is no mail server here, so
      the PIN is shown to you instead of emailed — which is
      what happens on the day if mail breaks.
   4. Take that Player ID and PIN to the game, Tournament.
      Play a round; the standings appear at the end.

  Nothing here is kept. Ctrl-C and the data is gone.
──────────────────────────────────────────────────────────────
`);
