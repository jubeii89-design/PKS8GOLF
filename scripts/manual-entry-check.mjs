/**
 * Taking entry money by PayPal and e-transfer.
 *
 * Neither tells this server anything — the money lands in an inbox or a bank
 * account — so a person confirms it, and that person is the only thing
 * standing between a signup and a playable PIN. These checks drive that path
 * the way an organiser would: somebody registers, quotes their ID when they
 * send the money, and an organiser marks them paid.
 *
 * The thing most worth pinning is what happens BEFORE confirmation. A signup
 * that could play without paying would be worse than no signup at all.
 *
 * Usage:  node scripts/manual-entry-check.mjs
 */
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { Db } from "../server/db.mjs";
import { chromiumPath } from "./lib/chromium.mjs";

const PORT = 8977;
const DATA_DIR = mkdtempSync(join(tmpdir(), "manual-entry-"));
const TOKEN = "manual-check-token";
const ETRANSFER = "tournament@example.com";
const PAYPAL = "https://paypal.me/example/25";

const children = [];
const killOnExit = () => { for (const c of children) { try { c.kill("SIGKILL"); } catch {} } };
process.on("exit", killOnExit);
process.on("uncaughtException", (e) => { console.error(e); killOnExit(); process.exit(1); });

let pass = 0, fail = 0;
const check = (cond, msg) => {
  if (cond) { console.log("ok:", msg); pass++; }
  else { console.error("FAIL:", msg); fail++; }
};

const relay = spawn(process.execPath, ["server/relay.mjs"], {
  env: {
    ...process.env, PORT: String(PORT), DATA_DIR, SESSION_SECRET: "manual-check",
    ADMIN_TOKEN: TOKEN, AS400_URL: "", ENTRY_FEE_CENTS: "2500", CURRENCY: "CAD",
    PAY_ETRANSFER_EMAIL: ETRANSFER, PAY_PAYPAL_URL: PAYPAL,
    PAY_NOTE: "Put your Player ID in the message field.",
    // Deliberately no Square. This is the whole point.
    SQUARE_ACCESS_TOKEN: "", SQUARE_LOCATION_ID: "",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
children.push(relay);
const logLines = [];
relay.stdout.on("data", (d) => logLines.push(String(d)));
relay.stderr.on("data", (d) => logLines.push(String(d)));

const base = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 80; i++) {
  try { await fetch(`${base}/health`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
}
const post = (path, body, token) => fetch(`${base}${path}`, {
  method: "POST",
  headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
});

// --- signups are open without a payment processor ----------------------
const t = await (await fetch(`${base}/tournament`)).json();
check(t.acceptingSignups === true, "signups are open with no Square configured");
check(t.entryMode === "manual", `entry mode is manual (got "${t.entryMode}")`);
check(t.payment?.etransferEmail === ETRANSFER, "the e-transfer address is published before signing up");
check(t.payment?.paypalUrl === PAYPAL, "so is the PayPal link");

// --- registering ---------------------------------------------------------
const signup = await post("/signup", { name: "Ada Lovelace", email: "ada@example.com" });
const created = await signup.json();
check(signup.status === 200, `signup succeeds (got ${signup.status})`);
check(typeof created.playerId === "string" && created.playerId.length > 0, `a player ID is issued (${created.playerId})`);
check(created.payment?.reference === created.playerId,
  "the payment reference IS the player ID — the only way to match a transfer to a signup");
check(created.payment?.etransferEmail === ETRANSFER, "they are told where to send it");
check(created.payment?.amountCents === 2500, "and how much");
check(!("pin" in created) && !("checkoutUrl" in created), "no PIN and no checkout URL come back");

// --- before confirmation, they cannot play ------------------------------
{
  const db = new Db(DATA_DIR);
  const row = db.playerById(created.playerId);
  check(row.status !== "paid", `status is not paid before anyone confirms (${row.status})`);
  check(row.pin_hash === null, "no PIN exists yet — an unpaid signup is inert");
  db.close();
}
// A refused join is a game-level answer, not an HTTP error — the client has
// to tell "not paid yet" apart from "wrong PIN" — so the refusal is in the
// body and checking the status code alone would pass on a wide-open server.
const sneak = await (await post("/join", { playerId: created.playerId, pin: "000000" })).json();
check(sneak.ok === false, "joining before payment is refused");
check(sneak.reason === "not-paid", `and says why: not-paid (got "${sneak.reason}")`);
check(!("seed" in sneak) && !("token" in sneak),
  "no deck seed and no session token leak to an unpaid player");

// --- the admin endpoint is guarded --------------------------------------
check((await post("/admin/mark-paid", { playerId: created.playerId })).status === 403,
  "marking paid needs the admin token");
check((await post("/admin/mark-paid", { playerId: created.playerId }, "wrong")).status === 403,
  "and rejects a wrong one");
check((await post("/admin/mark-paid", { playerId: "NOBODY" }, TOKEN)).status === 404,
  "an unknown player is a 404, not a silent success");

// --- the organiser confirms it, from the page ---------------------------
const exe = chromiumPath();
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));
page.on("dialog", (d) => void d.accept()); // the "have you actually seen the money" confirm

await page.goto(`${base}/admin`, { waitUntil: "networkidle" });
await page.fill("#token", TOKEN);
await page.click("#unlock");
await page.waitForSelector("#app:not([hidden])", { timeout: 8000 });
await page.waitForTimeout(400);

const row = page.locator("#attention tr", { hasText: "Ada Lovelace" }).first();
check(await row.count() > 0, "they appear under Needs attention, waiting on payment");
check((await page.locator("#attention").innerText()).includes(created.playerId),
  "their ID is on screen — it is what the organiser matches the transfer against");

await row.getByRole("button", { name: /Mark paid/i }).click();
await page.waitForSelector("#msg:not([hidden])", { timeout: 8000 });
await page.waitForTimeout(400);

{
  const db = new Db(DATA_DIR);
  const after = db.playerById(created.playerId);
  check(after.status === "paid", "the player is now paid");
  check(after.pin_hash !== null, "and a PIN was issued — the button did the work");
  db.close();
}

// --- confirming twice must not break the first PIN ----------------------
{
  const db = new Db(DATA_DIR);
  const before = db.playerById(created.playerId).pin_hash;
  db.close();
  const again = await (await post("/admin/mark-paid", { playerId: created.playerId }, TOKEN)).json();
  check(again.alreadyPaid === true, "a second confirmation says so rather than re-issuing");
  const db2 = new Db(DATA_DIR);
  check(db2.playerById(created.playerId).pin_hash === before,
    "and leaves the PIN alone — a double-click must not invalidate the one they were emailed");
  db2.close();
}

// --- the signup page a player actually uses ----------------------------
// The server returning instructions is only half of it: the page used to
// treat a missing checkout URL as a failure, so a registered player would
// have been told their entry had not worked.
if (process.env.SIGNUP_URL) {
  const sp = await browser.newPage({ viewport: { width: 900, height: 1000 } });
  const spErrors = [];
  sp.on("pageerror", (e) => spErrors.push(String(e)));
  await sp.goto(process.env.SIGNUP_URL, { waitUntil: "networkidle" });
  await sp.waitForSelector(".signup-form", { timeout: 8000 });
  await sp.fill('input[name="name"]', "Grace Hopper");
  await sp.fill('input[name="email"]', "grace@example.com");
  await sp.click(".signup-submit");
  await sp.waitForSelector(".pay-reference-value", { timeout: 8000 });

  const shown = await sp.locator(".signup-card").innerText();
  check(/registered/i.test(shown), "the page says they are registered, not that something went wrong");
  const ref = (await sp.locator(".pay-reference-value").innerText()).trim();
  check(ref.length > 0 && shown.includes(ref), `the reference is on screen (${ref})`);
  check(shown.includes(ETRANSFER), "the e-transfer address is shown");
  check(await sp.locator(".pay-method-link").count() === 1, "the PayPal link is shown");
  check(!/\bPIN\b.*\d{6}/.test(shown), "no PIN is printed on the page");
  check(spErrors.length === 0, `signup page has no errors (${spErrors.slice(0, 2).join(" | ")})`);
  if (process.env.OUT_DIR) await sp.screenshot({ path: `${process.env.OUT_DIR}/signup-howtopay.png`, fullPage: true });
  await sp.close();
}

check(!logLines.join("").match(/\b\d{6}\b/), "no PIN was written to the log");
check(pageErrors.length === 0, `no page errors (${pageErrors.slice(0, 2).join(" | ")})`);

await browser.close();
relay.kill("SIGTERM");
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
