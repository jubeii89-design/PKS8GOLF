/**
 * The configuration docs must not drift from the code.
 *
 * Every variable in this check was found the hard way: manual entry shipped
 * working and undocumented, the signup contract described a Square-only flow
 * that no longer existed, and the deploy guide recommended a workflow that
 * had never once succeeded. All of it looked fine until somebody tried to
 * follow it.
 *
 * So this reads what the relay actually calls process.env for, and insists
 * each one is written down. It is cheap and it catches the whole class.
 *
 * Usage:  node scripts/config-check.mjs
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

let pass = 0, fail = 0;
const check = (cond, msg) => {
  if (cond) { console.log("ok:", msg); pass++; }
  else { console.error("FAIL:", msg); fail++; }
};

// --- what the server actually reads --------------------------------------
const serverFiles = readdirSync(join(ROOT, "server"))
  .filter((f) => f.endsWith(".mjs"))
  .map((f) => readFileSync(join(ROOT, "server", f), "utf8"));

const used = new Set();
for (const src of serverFiles) {
  for (const m of src.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) used.add(m[1]);
  for (const m of src.matchAll(/process\.env\[["']([A-Z][A-Z0-9_]*)["']\]/g)) used.add(m[1]);
}

// Set by the shell or the platform, not by whoever configures a deployment —
// plus SQUARE_API_BASE, which exists so the checks can point at a stub
// instead of the real Square. Documenting it as a deployment setting would
// invite someone to set it, which is the opposite of what it is for.
const NOT_OURS = new Set([
  "NODE_ENV", "HOME", "PATH", "PWD", "TMPDIR", "CI",
  "PLAYWRIGHT_BROWSERS_PATH", "CHROMIUM_PATH",
  "SQUARE_API_BASE",
]);
const ours = [...used].filter((v) => !NOT_OURS.has(v)).sort();

check(ours.length > 10, `found the relay's settings (${ours.length})`);

// --- every one is in the reference env file ------------------------------
const envExample = readFileSync(join(ROOT, "deploy", "pks8golf.env.example"), "utf8");
const undocumentedInEnv = ours.filter((v) => !new RegExp(`^${v}=`, "m").test(envExample));
check(
  undocumentedInEnv.length === 0,
  undocumentedInEnv.length
    ? `deploy/pks8golf.env.example is missing: ${undocumentedInEnv.join(", ")}`
    : "every setting appears in deploy/pks8golf.env.example",
);

// --- and explained in the README -----------------------------------------
const readme = readFileSync(join(ROOT, "server", "README.md"), "utf8");
const undocumentedInReadme = ours.filter((v) => !readme.includes(v));
check(
  undocumentedInReadme.length === 0,
  undocumentedInReadme.length
    ? `server/README.md does not explain: ${undocumentedInReadme.join(", ")}`
    : "every setting is explained in server/README.md",
);

// --- nothing documented that no longer exists ----------------------------
// The other direction matters too: a variable removed from the code but left
// in the docs is someone setting something that does nothing.
const documented = [...envExample.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]);
const stale = documented.filter((v) => !used.has(v));
check(
  stale.length === 0,
  stale.length ? `documented but never read: ${stale.join(", ")}` : "nothing documented that the code no longer reads",
);

// --- the deploy config points at files that exist ------------------------
const bootstrap = readFileSync(join(ROOT, "deploy", "bootstrap.sh"), "utf8");
for (const f of ["pks8golf.service", "Caddyfile", "pks8golf.env.example"]) {
  check(bootstrap.includes(f) && readdirSync(join(ROOT, "deploy")).includes(f),
    `bootstrap.sh installs deploy/${f}, and it is in the repo`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
