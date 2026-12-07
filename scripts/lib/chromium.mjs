/**
 * Find the Chromium the browser-driven checks run in.
 *
 * Playwright's download layout is not stable — the directory has been
 * `chromium-<rev>/chrome-linux/chrome` and is now
 * `chromium-<rev>/chrome-linux64/chrome`, and there is a headless-shell build
 * alongside it. Every check script had the old path globbed inline, so one
 * change to the image broke all of them at once, each with a different
 * unhelpful error.
 *
 * So: look in all the known shapes, newest first, and if nothing is found say
 * where it looked rather than letting Playwright suggest an install that is
 * not the problem.
 */
import { existsSync, globSync } from "node:fs";

const ROOT = process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers";

const PATTERNS = [
  // Full Chromium, which is what anything checking real rendering wants.
  `${ROOT}/chromium-*/chrome-linux64/chrome`,
  `${ROOT}/chromium-*/chrome-linux/chrome`,
  `${ROOT}/chromium-*/chrome-linux*/chrome`,
  // Headless shell: lighter, no GPU path, fine for DOM assertions.
  `${ROOT}/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell`,
  `${ROOT}/chromium_headless_shell-*/*/chrome-headless-shell`,
];

/** The browser executable, or throws saying what was searched. */
export function chromiumPath() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  for (const pattern of PATTERNS) {
    // Newest revision first: the glob sorts lexically, which puts -1243 after
    // -999, so reverse rather than trust the order.
    const hit = globSync(pattern).sort().reverse().find(existsSync);
    if (hit) return hit;
  }
  // Say what is true everywhere rather than assuming which environment this
  // is. The first version of this message told the reader not to install a
  // browser, because in the dev sandbox one is provided and a download is
  // blocked — on a CI runner installing is precisely the fix, and the message
  // sent whoever hit it the wrong way.
  throw new Error(
    `no Chromium found under ${ROOT}. Looked for:\n  ${PATTERNS.join("\n  ")}\n\n` +
    `Point CHROMIUM_PATH at a browser, or PLAYWRIGHT_BROWSERS_PATH at the ` +
    `directory holding one.\n` +
    `On CI: install one first — the repo depends on playwright-core, which ` +
    `drives a browser but cannot fetch one — and set PLAYWRIGHT_BROWSERS_PATH ` +
    `to the same directory for the install step and the run step, or they ` +
    `will disagree.\n` +
    `In a sandbox that already provides one, a download will be blocked; find ` +
    `the existing browser instead.`,
  );
}
