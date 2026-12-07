# Deploying PKS8GOLF

There are two different things here and they deploy differently.

**The game** is a static Vite build (`dist/`) with three routes: `/` is the
portal, `/play/` is the game, `/signup/` is the reference signup page. It can
be served from anywhere that serves files.

**The tournament relay** is a server. It issues deck seeds, replays submitted
moves to compute scores itself, holds the roster and serves the standings. It
needs a long-lived process and a disk, and it cannot run on static hosting.

Running a tournament needs both. Solo PokerStr8ts and Practice need only the
first — they are entirely offline once loaded.

## For a tournament: Lightsail

**[DEPLOY-LIGHTSAIL.md](DEPLOY-LIGHTSAIL.md) is the runbook.** Fresh AWS
account to a working tournament, about an hour, most of it waiting for DNS.
The configuration it uses lives in [`deploy/`](deploy/):

| File | What it is |
|---|---|
| `bootstrap.sh` | One command: Node, Caddy, service account, build, start |
| `Caddyfile` | TLS, routing, the admin guard |
| `pks8golf.service` | systemd unit, hardened |
| `pks8golf.env.example` | Every setting, with the dangerous ones explained |
| `backup-to-s3.sh` | Ships database snapshots off the instance |

One instance, never two. The relay keeps three things in memory rather than
the database — the window that holds a freshly minted PIN, the signup rate
limiter, and the PIN lockout counter. A second instance would silently break
the claim screen and quietly double the brute-force allowance. Nothing would
error; it would just be wrong, on the one day it matters.

## For the game alone: GitHub Pages

`.github/workflows/deploy.yml` publishes `dist/` to Pages. It is **on demand
only**, because Pages is not enabled on this repository and so it has never
succeeded — every run failed at `configure-pages`, and a workflow that is
always red teaches everyone to ignore red.

To use it:

1. **Settings → Pages → Source: GitHub Actions.**
2. Run **Deploy PokerSt8ts to GitHub Pages** once from the Actions tab.
3. If you want it on every push to `main`, restore the `push:` trigger at the
   top of the workflow.

What you get is solo play and the portal. The Tournament button will ask for
a Player ID and reach nothing, because there is no relay — so either build
with `VITE_RELAY_URL` pointing at one, or treat the Pages site as a demo.

`vite.config.ts` sets `base: "./"`, so the build works at a domain root or a
project subpath without changes.

## Building

```bash
npm ci
npm run build:server      # the server's copy of the rules engine
npm run build             # dist/
```

`build:server` is not optional for a tournament: the relay will not start
without `server/lib/`, and it is what makes a replayed score mean the same
thing as a played one.

Two variables are baked in at build time, so the game has to be rebuilt to
change them:

```bash
VITE_RELAY_URL=https://pks8golf.example.com \
VITE_SIGNUP_URL=https://www.strategictitans.ca/tournament-signup \
npm run build
```

Leave `VITE_RELAY_URL` empty when the game and the relay share a hostname,
which is what `bootstrap.sh` does — then there is no CORS to get wrong.

## A single file to hand someone

```bash
npm run singlefile
```

Produces one ~4.8 MB HTML file with the script, styles, music and art inlined.
Double-click it; no server, no install, works offline. Solo and Practice play
fully; Tournament has nothing to talk to.

## Before the event

- **Take a Lightsail snapshot of the tested instance.** If anything goes
  wrong on the morning, restore it and move the static IP across — a couple
  of minutes, back to a known-good machine. It is the most valuable thing on
  this page.
- **Rehearse the restore once.** A backup you have never restored is a
  hypothesis.
- **Check mail actually arrives**, to a real inbox on a real provider. With
  SMTP unset the relay logs instead of sending, which is safe and means no
  player ever receives a PIN.
