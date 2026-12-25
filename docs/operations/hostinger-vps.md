# Deploying the pilot on a Hostinger VPS

This guide puts Lensmon AI on one Hostinger VPS for the BHIWANDI pilot. It follows `deployment.md`. The
difference is that Hostinger offers no managed PostgreSQL and no S3-compatible storage. So the database
(`--profile db`) and evidence storage (`--profile storage`, SeaweedFS) run on the same VPS. That is fine for a
pilot with one or two sites. Before taking paying customers, move the database to a managed PostgreSQL with
point-in-time recovery (`launch-checklist.md`).

**Not yet tried on Hostinger.** These steps use the same compose file that passed the lab and load tests, but
nobody has run them on a Hostinger VPS yet. Hostinger's plan names, panel menus and limits change: check them
in hPanel.

Do everything below yourself, in hPanel and over SSH. Never paste passwords, keys or the filled-in
`deploy/.env` into a chat, ticket or email.

## Quick path: the install script

After the VPS exists and the code is on it (steps 1, 2 and the "get the code" part of step 4), one script does
steps 3 to 6:

```bash
cd /opt/lensmon && sudo bash deploy/install-vps.sh
```

It asks for:
* the domain (default `lensmonai.com`, so the app is `app.lensmonai.com`);
* the server IP (detected);
* your email for certificate notices;
* the IP allowed to use SSH (your current one is suggested);
* the sending mailbox and its password (typed on the server, not shown);
* the backup public key (`age1…`).

Then it:
* installs Docker and the firewall rules;
* writes `deploy/.env`, generating every password and key;
* builds the images, starts the database and storage, creates the evidence bucket and migrates;
* starts everything, including AI, and checks health;
* offers to create the Super Admin;
* adds the nightly backup when a backup bucket is set.

Running it again keeps the generated secrets. The sections below explain each step, for checking or doing it
by hand.

## 1. Choose the VPS

| What | Choice | Why |
|---|---|---|
| Plan | **KVM 4** (4 vCPU, 16 GB RAM) at least. **KVM 8** if AI runs on all ~24 BHIWANDI cameras | AI uses about one CPU core for every 4 cameras at 2 fps (`docs/ai-evaluation.md`). 24 cameras is about 6 cores on top of the app. |
| Location | **India** (Mumbai) if hPanel offers it; otherwise the nearest Asia location | Lower delay for live video. Customer data stays in India (privacy policy). |
| Operating system | **Ubuntu 24.04** (plain, no control panel) | What the stack is tested on |
| SSH | Add your SSH public key when creating the VPS. Disable password login afterwards. | |
| Backups | Turn on Hostinger's own VPS backups or snapshots if your plan has them, as well as step 8 | A whole-server copy, in case the disk is lost |

With a KVM 4, start AI on the most important cameras (`AI_MAX_CAMERAS`, `AI_CPUS=3`) and add more while
watching CPU in Grafana.

## 2. Domain and DNS (Hostinger DNS zone)

In hPanel → Domains → your domain → **DNS / Nameservers → DNS records**, add:

| Type | Name | Points to | TTL |
|---|---|---|---|
| A | `app` | the VPS's IPv4 address | 300 |
| A | `video` | the VPS's IPv4 address | 300 |

The app then lives at `app.<your-domain>` and live video at `video.<your-domain>`. Wait until both names
resolve to the VPS before the first start (`dig +short app.<your-domain>`), because Caddy requests HTTPS
certificates at start-up.

## 3. Firewall

In hPanel → VPS → **Security → Firewall**, create a rule set and attach it to the VPS. Do the same on the
server with `ufw`, so the server stays protected if the panel rules are ever detached.

| Port | Protocol | From | For |
|---|---|---|---|
| 22 | TCP | your own IP only | SSH |
| 80, 443 | TCP | anywhere | Web app and HTTPS certificates |
| 443 | UDP | anywhere | HTTP/3 |
| 8189 | UDP | anywhere | Live video (WebRTC) |
| 8554 | TCP | anywhere | Edge devices sending camera video (the BHIWANDI SmartPSS PC) |

```bash
sudo ufw default deny incoming
```

```bash
sudo ufw allow from <your-ip> to any port 22 proto tcp
```

```bash
sudo ufw allow 80,443/tcp && sudo ufw allow 443/udp && sudo ufw allow 8189/udp && sudo ufw allow 8554/tcp
```

```bash
sudo ufw enable
```

Do not open 5432 (database), 6379 (Redis), 8333 (storage) or 3001 (Grafana). They stay inside Docker.

## 4. Prepare the server

```bash
sudo apt-get update && sudo apt-get -y upgrade && sudo apt-get install -y git age unattended-upgrades
```

```bash
curl -fsSL https://get.docker.com | sudo sh
```

```bash
sudo usermod -aG docker $USER
```

Log out and back in. Then get the code. The repository is private, so add a **read-only deploy key**:
1. On the VPS, run `ssh-keygen -t ed25519 -f ~/.ssh/lensmon_deploy -N ""`.
2. Add `~/.ssh/lensmon_deploy.pub` in GitHub → repository → Settings → Deploy keys, with write access **off**.

```bash
sudo mkdir -p /opt/lensmon && sudo chown $USER /opt/lensmon
```

```bash
GIT_SSH_COMMAND="ssh -i ~/.ssh/lensmon_deploy" git clone git@github.com:adityasingh018adi-debug/Lensamon-AI.git /opt/lensmon
```

## 5. Configure `deploy/.env`

```bash
cd /opt/lensmon/deploy && ./setup.sh
```

The first run creates `deploy/.env` from the example. Edit it (`nano .env`):

| Setting | Value on Hostinger |
|---|---|
| `LENSMON_DOMAIN` / `LENSMON_MEDIA_DOMAIN` | `app.<your-domain>` / `video.<your-domain>` |
| `MEDIA_PUBLIC_HOST` | the VPS's IPv4 address |
| `ACME_EMAIL` | an address you read |
| Database | Uncomment the four `--profile db` passwords and leave them empty (setup generates them). Set the three URLs to the `postgres` service: `DATABASE_URL=postgres://lensmon_app:<LENSMON_APP_PASSWORD>@postgres:5432/lensmon`, and the same pattern for `lensmon_migrator` and `lensmon_backup`. |
| Evidence storage | `S3_ENDPOINT=http://seaweedfs:8333`, `S3_FORCE_PATH_STYLE=true`, `S3_REGION=us-east-1`, `S3_SERVER_SIDE_ENCRYPTION=` (empty). Copy `seaweedfs-s3.json.example` to `seaweedfs-s3.json`, put in a new random key pair, and use the same pair for `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`. |
| Email | A Hostinger mailbox on your domain works for a pilot: `SMTP_URL=smtps://alerts%40<your-domain>:<password>@smtp.hostinger.com:465` (write `@` in the user name as `%40`). Check the mailbox's daily sending limit in hPanel. Add the SPF, DKIM and DMARC records hPanel suggests. |
| `BACKUP_*` | A bucket **outside** Hostinger (step 8) |
| `RAZORPAY_*` | Leave empty for the pilot |

`setup.sh` does not generate the database passwords, so fill the four `--profile db` passwords yourself with
`openssl rand -base64 30 | tr -d '/+='`. Copy each one into its URL. Then run `./setup.sh` again until it says
the file looks complete. Store `deploy/.env` in your password manager. The `CREDENTIALS_ENCRYPTION_KEYS` line
must also be kept offline: without it, saved camera passwords cannot be recovered.

## 6. Build and start

```bash
cd /opt/lensmon/deploy && docker compose -f docker-compose.prod.yml --profile db --profile storage build
```

```bash
docker compose -f docker-compose.prod.yml --profile db --profile storage up -d postgres seaweedfs
```

```bash
docker compose -f docker-compose.prod.yml --profile db --profile tools run --rm migrate
```

```bash
docker compose -f docker-compose.prod.yml run --rm -it api node dist/scripts/create-super-admin.js
```

```bash
docker compose -f docker-compose.prod.yml --profile db --profile storage --profile ai --profile monitoring up -d
```

Create the evidence bucket once, using the name in `S3_BUCKET`. The API checks that the bucket exists but does
not create it:

```bash
echo "s3.bucket.create -name lensmon-evidence" | docker compose -f docker-compose.prod.yml --profile storage exec -T seaweedfs weed shell
```

Restart api and worker. Super Admin → System status → *Object storage* must read **Healthy**. Then run the checks in `deployment.md` §6: `https://app.<your-domain>/api/health` is all `ok`; sign in as
Super Admin (two-factor set-up is forced); System status is healthy.

## 7. Connect BHIWANDI

1. As Super Admin, create the client company and its subscription with enough cameras (about 24).
2. As the client admin: Cameras → Edge devices → Add, then follow the **Windows PC** tab on the SmartPSS PC.
3. Cameras → **Import from NVR** for the Dahua channels, choosing the Edge device as the connection.
4. Watch Camera health for a day before turning on AI rules.

## 8. Backups (before any real footage or alerts are stored)

Everything lives on one disk, so backups must leave the VPS.

1. Create a bucket at a separate provider: Cloudflare R2, or AWS S3 in `ap-south-1` (Mumbai). Use a key that
   can only write to that bucket. Set a 35-day delete rule.
2. Put its details in `BACKUP_S3_*`. On **your own computer**, run `age-keygen -o lensmon-backup-key.txt`. Put the
   public key (`age1…`) in `BACKUP_AGE_RECIPIENT`, and keep the private key file off the server, in two places.
3. Add the nightly cron from `deployment.md` §7, with `--profile db` added. Set `BACKUP_PING_URL` so a missed
   night alerts you.
4. Evidence snapshots in SeaweedFS are not in the database dump. For the pilot, rely on Hostinger's VPS backups
   for them, or copy the `seaweed_data` volume to the backup bucket weekly.
5. **Run a restore drill** (`backup-recovery.md`) before telling the client the system is live.

## 9. Limits of this setup

* One server: if the VPS is down, the app, alerts and live view are down. Edge devices keep trying and recover
  on their own when it is back.
* Self-hosted PostgreSQL has no point-in-time recovery. The worst-case loss is everything since the last
  nightly backup.
* Live video on mobile data may need a TURN server (`deployment.md`, Live video). Test it from a phone on 4G.
* Before paying customers: managed PostgreSQL, the evidence bucket at an S3 provider, and the rest of
  `launch-checklist.md`.
