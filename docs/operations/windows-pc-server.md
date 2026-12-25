# Running the pilot on an on-site Windows PC (BHIWANDI)

For the first pilot, Lensmon runs on a Windows PC at the site itself, on the same network as the Dahua NVR. The
Edge agent runs on the same PC. Nobody can reach it from the internet: phones and laptops reach it through
**Tailscale**, a private network app. Tailscale also gives the PC an HTTPS address, which the app requires.

```
NVR ──LAN──► Windows PC: Edge agent ─► Lensmon (Docker Desktop) ◄─ Tailscale ─► phones / laptops
```

**Not yet tried on Windows.** The PC-mode files were checked on Linux, where the app answered through the port
Tailscale forwards to. Docker Desktop, WSL and Tailscale themselves have not been run with it. If a step fails,
keep the message it shows.

When the VPS is ready, move to `hostinger-vps.md` (same install script without `--pc`). Clients without Tailscale
can then use `https://app.lensmonai.com`.

## What the PC needs

* Windows 10 or 11, 64-bit, with virtualisation on (Docker Desktop checks this).
* **16 GB RAM or more** and 4+ CPU cores. AI on many cameras needs more cores: start AI on a few cameras.
* 100 GB or more free on an SSD.
* Wired network on the same LAN as the NVR. A UPS.
* It must stay on and signed in to Windows. Docker Desktop runs only while a user is signed in.

## 1. Tailscale

1. Install Tailscale for Windows from tailscale.com and sign in. Use an account you control; it owns the network.
2. In the Tailscale admin console → **DNS**: turn on **MagicDNS** and **HTTPS Certificates**.
3. Note the PC's name (like `desktop-ik50q9h.tail1234.ts.net`) and its IP (`100.x.y.z`), from the Tailscale icon
   → this device. The install script detects them when it can.
4. Check the free plan's current user and device limits before inviting client staff.

## 2. WSL and Docker Desktop

1. PowerShell as Administrator: `wsl --install -d Ubuntu`, then restart and create the Ubuntu user it asks for.
2. Install **Docker Desktop**, version 4.27 or newer. Settings:
   * General: **Use the WSL 2 based engine**; **Start Docker Desktop when you sign in**.
   * Resources → WSL integration: turn on **Ubuntu**.
   * Resources → Advanced: give it most of the memory (for example 12 GB of 16).
3. Windows Settings → System → Power: Sleep **Never**. Windows Update: set active hours so it does not restart
   during shifts.

## 3. Get the code (in Ubuntu)

Open **Ubuntu** from the Start menu:

```bash
sudo apt-get update && sudo apt-get install -y git age python3
```

```bash
ssh-keygen -t ed25519 -f ~/.ssh/lensmon_deploy -N ""
```

Add `~/.ssh/lensmon_deploy.pub` in GitHub → repository → Settings → Deploy keys (write access **off**). Then:

```bash
GIT_SSH_COMMAND="ssh -i ~/.ssh/lensmon_deploy" git clone git@github.com:adityasingh018adi-debug/Lensamon-AI.git ~/lensmon
```

Keep the code inside Ubuntu (`~/lensmon`), not on `C:`. It is much faster there.

## 4. Install

The backup key: on this PC or another computer, run `age-keygen -o lensmon-backup-key.txt`. Keep that file off
the server folder, in two safe places, and have its public key (`age1…`) ready.

```bash
cd ~/lensmon && bash deploy/install-vps.sh --pc
```

It asks for:
* the Tailscale name and IP;
* your email;
* the sending mailbox (for example `alerts@lensmonai.com` on Hostinger email) and its password, which is typed
  here and not shown;
* the backup public key.

Then it builds and starts everything with the database, storage and AI on this PC, and offers to create the
Super Admin. The first build takes 15–30 minutes.

Where the script cannot run Tailscale commands itself, it prints them. Run those in **PowerShell as
Administrator**:

```bash
tailscale serve --bg --https=443 http://127.0.0.1:8080
```

```bash
tailscale serve --bg --https=8443 http://127.0.0.1:8889
```

```bash
New-NetFirewallRule -DisplayName "Lensmon live video" -Direction Inbound -Protocol UDP -LocalPort 8189 -InterfaceAlias Tailscale -Action Allow
```

The first two make `https://<pc-name>` (the app) and `https://<pc-name>:8443` (live video signalling) available
on your Tailscale network. The third lets live video through Windows Firewall, on the Tailscale network only.

## 5. Check

1. On the PC, open `https://<pc-name>.<tailnet>.ts.net` and sign in as Super Admin. Two-factor set-up is forced.
2. On your phone: install Tailscale, sign in to the same network, and open the same address.
3. Super Admin → System status: everything healthy. "Email" shows healthy once the mailbox details are right.

## 6. Connect the cameras

1. Super Admin: create the client company and its plan with enough cameras.
2. As the client admin: Cameras → Edge devices → Add → **Windows PC** tab. Follow it **on this same PC**. Its
   commands enrol with `https://<pc-name>.<tailnet>.ts.net`. Video goes to `127.0.0.1:8554` on the PC, so it never
   leaves the building.
3. Cameras → **Import from NVR**: the NVR's LAN address, the Dahua channels, and this Edge device.
4. Watch Camera health for a day before turning on AI rules.

## 7. Backups

The database and snapshots live on this PC's disk. Set a backup bucket outside the PC (`hostinger-vps.md` step 8:
Cloudflare R2 or AWS S3 Mumbai), fill `BACKUP_S3_*` in `~/lensmon/deploy/.env`, and run the install again. It
builds the backup image and prints the Windows Task Scheduler command for a nightly backup. Then run one restore
drill (`backup-recovery.md`).

## Limits of a PC server

* When the PC is off, asleep, restarting for updates or signed out, Lensmon is down. Alerts stop, and nothing is
  recorded by Lensmon (the NVR keeps recording on its own).
* Only people on your Tailscale network can open it. This is good for privacy, but every user needs the
  Tailscale app.
* AI shares the CPU with Windows and SmartPSS. Keep AI to the cameras that matter until a bigger machine or the
  VPS is ready.
* Daily backups off the PC are required, because a disk failure would lose everything.
