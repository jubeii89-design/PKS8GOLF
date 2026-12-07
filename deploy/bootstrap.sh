#!/usr/bin/env bash
#
# Provision a fresh Lightsail instance to run PKS8GOLF.
#
# Read it before you run it — it is your machine. It installs Node and Caddy,
# creates a service account, builds the game, and starts the relay. It does
# not touch DNS, the Lightsail firewall, or your secrets; those are steps
# 3-5 and 7 of DEPLOY-LIGHTSAIL.md and have to be done by hand.
#
# Usage, on the instance, as the ubuntu user:
#
#   sudo DOMAIN=pks8golf.example.com bash bootstrap.sh
#
# Safe to re-run: that is also how you deploy an update.
#
set -euo pipefail

: "${DOMAIN:?set DOMAIN to the subdomain you configured, e.g. DOMAIN=play.strategictitans.ca}"
REPO="${REPO:-https://github.com/jubeii89-design/PKS8GOLF.git}"
BRANCH="${BRANCH:-main}"
APP_DIR=/opt/pks8golf
DATA_DIR=/var/lib/pks8golf

step() { printf '\n\033[1;32m==>\033[0m %s\n' "$1"; }

if [[ $EUID -ne 0 ]]; then echo "run with sudo" >&2; exit 1; fi

step "System packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq git curl ca-certificates gnupg unzip \
	debian-keyring debian-archive-keyring apt-transport-https

step "Node.js 22"
# The relay stores everything in node:sqlite, which does not exist before
# Node 22. 22.23+ runs it unflagged, which is what the service file assumes.
if ! command -v node >/dev/null || [[ "$(node -v)" != v22.* && "$(node -v)" != v24.* ]]; then
	curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
	apt-get install -y -qq nodejs
fi
node -v

step "Caddy"
if ! command -v caddy >/dev/null; then
	curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
		| gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
	curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
		> /etc/apt/sources.list.d/caddy-stable.list
	apt-get update -qq
	apt-get install -y -qq caddy
fi
caddy version

step "AWS CLI (for shipping backups to S3)"
if ! command -v aws >/dev/null; then
	curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o /tmp/awscli.zip
	unzip -q -o /tmp/awscli.zip -d /tmp/awscli
	/tmp/awscli/aws/install --update
	rm -rf /tmp/awscli /tmp/awscli.zip
fi

step "Service account and directories"
# A system user with no login and no home: it owns the data and nothing else.
id -u pks8golf >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin pks8golf
install -d -o pks8golf -g pks8golf -m 750 "$DATA_DIR" "$DATA_DIR/data" "$DATA_DIR/backups"
install -d -o caddy -g caddy -m 755 /var/log/caddy

step "Source"
if [[ -d "$APP_DIR/.git" ]]; then
	git -C "$APP_DIR" fetch --depth 1 origin "$BRANCH"
	git -C "$APP_DIR" reset --hard "origin/$BRANCH"
else
	git clone --depth 1 --branch "$BRANCH" "$REPO" "$APP_DIR"
fi

step "Build"
cd "$APP_DIR"
npm ci --no-audit --no-fund
# The server's own copy of the rules engine. The relay will not start without
# it, and this is what makes a replayed score mean the same as a played one.
npm run build:server
# The browser bundle. Same origin, so the client needs no absolute URL.
VITE_RELAY_URL="" VITE_SIGNUP_URL="/signup/" npm run build
test -f "$APP_DIR/dist/index.html" || { echo "build produced no dist/index.html" >&2; exit 1; }
test -d "$APP_DIR/server/lib"      || { echo "build:server produced no server/lib" >&2; exit 1; }

step "Secrets file"
if [[ ! -f /etc/pks8golf.env ]]; then
	install -m 600 -o root -g root "$APP_DIR/deploy/pks8golf.env.example" /etc/pks8golf.env
	# Mint the two that must never be guessable, so the box is never up with
	# a blank or placeholder secret.
	sed -i "s|^SESSION_SECRET=.*|SESSION_SECRET=$(openssl rand -hex 32)|" /etc/pks8golf.env
	sed -i "s|^ADMIN_TOKEN=.*|ADMIN_TOKEN=$(openssl rand -hex 24)|"      /etc/pks8golf.env
	sed -i "s|pks8golf.example.com|${DOMAIN}|g"                           /etc/pks8golf.env
	echo "created /etc/pks8golf.env — edit it for mail, payment and tournament details"
else
	echo "/etc/pks8golf.env already exists, left alone"
fi

step "Relay service"
install -m 644 "$APP_DIR/deploy/pks8golf.service" /etc/systemd/system/pks8golf.service
systemctl daemon-reload
systemctl enable --now pks8golf
systemctl restart pks8golf
sleep 2
systemctl is-active --quiet pks8golf || { journalctl -u pks8golf -n 30 --no-pager; exit 1; }

step "Caddy site"
install -m 644 "$APP_DIR/deploy/Caddyfile" /etc/caddy/Caddyfile
sed -i "s|pks8golf.example.com|${DOMAIN}|g" /etc/caddy/Caddyfile
caddy fmt --overwrite /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile
systemctl reload caddy || systemctl restart caddy

step "Checks"
curl -fsS http://127.0.0.1:8787/health && echo
cat <<EOF

Done on the instance side.

  Relay      systemctl status pks8golf
  Logs       journalctl -u pks8golf -f
  Caddy      journalctl -u caddy -f
  Admin tok  sudo grep ADMIN_TOKEN /etc/pks8golf.env

Still to do by hand:
  1. Open 443 in the LIGHTSAIL firewall (Networking tab) — not just ufw.
  2. Point ${DOMAIN} at the instance's STATIC IP.
  3. Fill in SMTP and payment details in /etc/pks8golf.env, then:
       sudo systemctl restart pks8golf
  4. Put your own IP in the admin guard in /etc/caddy/Caddyfile, then:
       sudo systemctl reload caddy
  5. Set up the S3 backup sync (step 9 of DEPLOY-LIGHTSAIL.md).

Then from your own machine:  curl -fsS https://${DOMAIN}/health
EOF
