# Deploying PKS8GOLF on Amazon Lightsail

Fresh AWS account to a working tournament at `https://<your-subdomain>/`.
About an hour the first time, most of it waiting for DNS.

Replace `pks8golf.example.com` with your subdomain throughout. Using
`bootstrap.sh`, you type it once.

---

## The two things that trip everyone up

Read these first; they cost the most time when missed.

**Lightsail has its own firewall, separate from the operating system's.**
Opening a port with `ufw` inside the instance does nothing if the Lightsail
firewall still blocks it. A fresh instance may allow only SSH. Caddy will
appear to work, the certificate will fail, and the logs will say something
unhelpful about a challenge timing out. Step 4 fixes this — do it before
step 6.

**Lightsail instances cannot use IAM roles.** This is the one real difference
from EC2. To let the instance write backups to S3 you create an IAM user with
an access key and store it on the box — there is no role to attach. Step 9
does this with a policy scoped to one bucket prefix.

---

## 1. Create the instance

Lightsail console → **Create instance**.

| Field | Value |
|---|---|
| Region | The one your account already works in. If you signed up with Google or GitHub, your project has a region — use it, or the sign-in and the console will keep disagreeing with each other. |
| Platform | Linux/Unix |
| Blueprint | **OS Only → Ubuntu 24.04 LTS** |
| Plan | The 1 GB / 2 vCPU tier is enough. Take 2 GB for the event month if you want headroom. |
| Name | `pks8golf` |

Do **not** pick a Node.js blueprint. Those ship an old bundled Node and a
preconfigured Apache you would then have to undo.

> **Why this size is fine.** A full field of 100 players is roughly 3,600
> move submissions across an afternoon. The only sustained traffic is the
> leaderboard poll at 10-second intervals — about 10 requests a second at
> full field. The one burst worth the extra RAM is PIN hashing at join time,
> which is deliberately expensive.

## 2. Attach a static IP

**Networking → Create static IP → attach it to `pks8golf`.**

Not optional. The default public IP changes whenever the instance is stopped
and started, which would silently break your DNS record. A static IP is free
while attached to a running instance.

Note the address. Everything below calls it `STATIC_IP`.

## 3. Point the subdomain at it

At your registrar, add:

```
Type: A      Name: pks8golf      Value: STATIC_IP      TTL: 300
```

**In the Name field, put only the label** — `pks8golf`, not the full
hostname. Most registrars append the domain for you, and typing the whole
thing gives you `pks8golf.example.com.example.com`, which resolves for nobody
and looks right in the panel.

**Do not go further until this resolves:**

```bash
dig +short pks8golf.example.com @8.8.8.8
# must print STATIC_IP
```

Querying `8.8.8.8` directly sidesteps your own resolver's cached "doesn't
exist" answer, which is why a new record often looks broken long after it is
live. Let's Encrypt allows 5 failed validations per hostname per hour; start
Caddy early and you burn them, then wait.

Skip the AAAA record. With one, you must also open 443 on the separate
**IPv6** firewall list in step 4, or the site works for some visitors and not
others — the worst kind of failure to diagnose.

## 4. Open the Lightsail firewall

Instance → **Networking** → **IPv4 Firewall**. Make sure both are present:

| Application | Protocol | Port |
|---|---|---|
| HTTP | TCP | 80 |
| HTTPS | TCP | 443 |

Port 80 is not optional even though the site is HTTPS: Caddy needs it for the
certificate challenge and to redirect visitors.

Do not open 8787. The relay listens on localhost and is reached through Caddy.

## 5. Connect

Easiest: the **Connect using SSH** button in the console — a browser
terminal, no key files. Or:

```bash
chmod 400 LightsailDefaultKey-REGION.pem
ssh -i LightsailDefaultKey-REGION.pem ubuntu@STATIC_IP
```

The user is `ubuntu`.

## 6. Run the bootstrap

```bash
sudo apt-get update && sudo apt-get upgrade -y
curl -fsSL https://raw.githubusercontent.com/jubeii89-design/PKS8GOLF/main/deploy/bootstrap.sh -o bootstrap.sh
less bootstrap.sh          # read it; it is your machine
sudo DOMAIN=pks8golf.example.com bash bootstrap.sh
```

It installs Node 22 and Caddy, creates a locked-down `pks8golf` service
account, clones and builds both halves, mints the two secrets, installs the
systemd unit and the Caddy site, and starts everything. Re-running it is safe
— that is how you deploy an update.

**Node 22 on purpose.** The relay stores everything in `node:sqlite`, which
does not exist before Node 22. If you end up on 22.5–23.3, the service file
also needs `--experimental-sqlite` on its `ExecStart` line.

## 7. Fill in the secrets

`SESSION_SECRET` and `ADMIN_TOKEN` were generated for you. The rest is yours:

```bash
sudo nano /etc/pks8golf.env
sudo systemctl restart pks8golf
```

Set the tournament details, how players pay, and the mail settings.
`server/README.md` is the authority on every variable.

> **`SESSION_SECRET` must never change again.** It signs the session tokens
> carrying each player's deck seed. Rotating it mid-event invalidates every
> live token at once and throws the whole field out of their rounds
> simultaneously.

Your admin password:

```bash
sudo grep ADMIN_TOKEN /etc/pks8golf.env
```

### Taking entry money

With no Square token configured, the relay uses the manual path: players
register, are shown how to pay, and an organiser confirms each payment from
`/admin`. Set at least one of:

```
PAY_ETRANSFER_EMAIL=tournament@strategictitans.ca
PAY_PAYPAL_URL=https://paypal.me/yourname/25
```

The **player's ID is the payment reference.** It is the only thing linking
money arriving in a bank account to an entry in the roster — an e-transfer
shows up as a name and an amount, and two players called Gordon both sent
$25. Players are told to quote it; the admin page shows it next to each name.

## 8. Lock down the admin page, then go live

```bash
curl -s https://api.ipify.org        # your own address, from your own machine
sudo nano /etc/caddy/Caddyfile       # put it in the `not remote_ip` line
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

This matters more in manual-payment mode than it looks: `/admin` is the only
place anyone becomes playable, so the token is a key to the tournament.

If you will be on a phone hotspot or club wifi and cannot pin an address, use
the `basic_auth` alternative commented in the Caddyfile. Generate the hash
with `caddy hash-password`.

Then, from your own machine:

```bash
curl -fsS https://pks8golf.example.com/health
```

The first request takes a few seconds while Caddy obtains the certificate.
Watch it with `journalctl -u caddy -f`. Then open the game and play a round.

## 9. Backups off the box

The relay snapshots its own database into `BACKUP_DIR` every few minutes.
That survives a corrupted database but not a lost instance, so the snapshots
need to leave.

**Create the bucket** (S3 console, same region):

- **Block all public access**: on
- **Bucket versioning**: enabled, so an overwritten or corrupted snapshot is
  still recoverable

**Create an IAM user** (no console access) with this inline policy, which can
write to one prefix and read nothing:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::YOUR-BUCKET"
    },
    {
      "Effect": "Allow",
      "Action": "s3:PutObject",
      "Resource": "arn:aws:s3:::YOUR-BUCKET/pks8golf/*"
    }
  ]
}
```

Then on the instance:

```bash
sudo -u pks8golf aws configure          # paste the key and secret, set the region
sudo -u pks8golf S3_BUCKET=YOUR-BUCKET /opt/pks8golf/deploy/backup-to-s3.sh
```

Run it by hand once, as above. An IAM mistake should surface now, not on
event day. Then schedule it:

```bash
echo 'S3_BUCKET=YOUR-BUCKET
*/15 * * * * pks8golf /opt/pks8golf/deploy/backup-to-s3.sh >/dev/null' \
  | sudo tee /etc/cron.d/pks8golf-backup
```

**Also turn on Lightsail automatic snapshots** (instance → Snapshots tab).
Those image the whole disk daily for a few cents. The S3 sync protects the
data; the snapshot protects the configured machine.

## 10. Before the event

**Take a manual snapshot** of the fully configured, tested instance. Name it
something like `pks8golf-tested-<date>`.

This is your insurance. If anything goes wrong on tournament morning, restore
it into a new instance, move the static IP across, and you are back on a
known-good machine in a couple of minutes. It is the single most valuable
thing on this page.

**Set an alarm**: instance → Metrics → *Status check failed* → add alarm →
notify your email.

**Rehearse the restore once.** A backup you have never restored is a
hypothesis.

---

## Deploying a change

```bash
ssh ubuntu@STATIC_IP
sudo DOMAIN=pks8golf.example.com bash /opt/pks8golf/deploy/bootstrap.sh
```

It fetches, rebuilds and restarts. `/etc/pks8golf.env` is left alone — but
the bootstrap reinstalls the Caddyfile from the repo, so keep your admin IP
edit in the repo copy too, or re-apply it after.

## About mail

Without working mail, marking a player paid mints a PIN that reaches nobody.
The tournament cannot run.

**Do not reach for Amazon SES just because you are on AWS.** A new SES
account is sandboxed and can only send to addresses you have personally
verified — useless for public signup — and production access is a support
request that takes about a day and can be refused. If you want SES, request
production access well before the event.

Otherwise use a transactional provider such as Resend or Postmark. The hard
part of email is deliverability: SPF, DKIM and DMARC on your domain, so that
100 tournament PINs do not land in spam. `server/email.mjs` already speaks
SMTP, so this is DNS records and a key, not code.

## Troubleshooting

| Symptom | Cause |
|---|---|
| Certificate never issues | 443 closed in the **Lightsail** firewall (step 4), or DNS not resolving yet |
| Works for some visitors, not others | An AAAA record with the IPv6 firewall closed |
| `curl https://...` hangs but `curl http://127.0.0.1:8787/health` works | Caddy, not the relay — `journalctl -u caddy -f` |
| Relay will not start | `journalctl -u pks8golf -n 50`. Usually a missing `server/lib` (run `npm run build:server`) or a blank `SESSION_SECRET` |
| Everyone thrown out mid-round | `SESSION_SECRET` changed |
| A player says their PIN is wrong | Check the lockout on the admin page and use **Unlock** |
| Players register but never get a PIN | Manual mode: somebody has to press **Mark paid & send PIN**. Check mail is configured too |
| Site reachable by IP but not by name | DNS not propagated; Caddy only answers to the hostname in its config |

## What this deliberately does not do

**No load balancer, and never a second instance.** The relay keeps three
things in memory rather than the database: the claim window holding a freshly
minted PIN, the signup rate limiter, and the PIN lockout counter. A second
instance would silently break the claim screen — a player landing on the one
that does not have their PIN — and quietly double the brute-force allowance.
Nothing would error. One instance is a requirement, not a cost saving.

**No Lightsail-managed certificate.** Those attach only to load balancers,
container services and CDN distributions, never to a plain instance. Caddy
gets and renews a real certificate on the box; do not create a load balancer
to get one.

**No separate static host.** Serving the game and the API from one hostname
means `ALLOWED_ORIGINS` stays empty and CORS is not a category of bug that
can exist for you.
