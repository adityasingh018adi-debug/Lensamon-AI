# Cameras, live video and the Edge agent (Phase 3)

This document describes how cameras are connected, checked and watched, and what was and was
not verified.

## Components

| Component | Where | Role |
|---|---|---|
| **API** (`apps/api`) | cloud | Camera CRUD, plan limits, encrypted credentials, probing, playback tokens, gateway sync, the gateway's auth hook, Edge device API |
| **Worker** (`apps/api/src/worker.ts`) | cloud | BullMQ: health sweep every 60 s, per-camera checks (concurrency 20), silent-Edge detection, gateway reconciliation, 30-day pruning |
| **Media gateway** (MediaMTX 1.22.1, MIT) | cloud | Receives RTSP from Edge devices or pulls direct cameras; serves browsers over WebRTC (WHEP). Authorises **every** read, publish and API call through the API |
| **Edge agent** (`apps/edge`) | customer site | Enrols with a one-time code, gets its cameras' details, probes them locally (ONVIF + RTSP), relays streams **outbound** to the gateway with `ffmpeg -c copy` |
| **Web** (`apps/web`) | cloud | Cameras list, connection wizard, live grid 1/4/9/16, camera page, health dashboard, Edge devices, viewer camera access |

## Connection modes

**Edge (recommended).** The camera stays on the site's private network. The Edge agent makes only
outgoing HTTPS connections to the API and outgoing RTSP connections to the gateway, so no port forwarding is
needed. Private addresses such as `192.168.1.64` are allowed here because only the agent, on that
network, connects to them.

**Direct.** For cameras or NVRs with a public address. Before every probe, and before the gateway is
told to pull, the host is resolved and checked by the SSRF guard (private, loopback, link-local,
CGNAT, metadata and reserved ranges refused; port allow-list). Probes connect to the **validated IP**
and send the user's host name only in the request, so DNS rebinding cannot redirect them. The gateway is
configured with the validated IP as well.

## Probing (connection test)

`probeCamera` (shared by the API and the Edge agent):

1. Validate the address (direct mode).
2. If the brand is *ONVIF auto-detect*: `GetDeviceInformation`, `GetProfiles`, `GetStreamUri`
   (WS-Security digest with clock-offset correction, HTTP digest fallback).
3. RTSP `OPTIONS` + `DESCRIBE` on the main stream (Basic/Digest auth), parse SDP, read H.264
   resolution from the SPS.
4. The same for the sub-stream; if it fails the camera is saved without one and the grid uses the
   main stream.

Error codes, each with a plain-language message (`PROBE_MESSAGES`): `invalid_url`, `invalid_host`,
`port_not_allowed`, `dns_failed`, `private_address`, `unreachable`, `timeout`, `not_rtsp`,
`auth_failed`, `stream_not_found`, `no_video`, `unsupported_codec`, `camera_error`, `network_error`,
`onvif_not_supported`, `edge_offline`.
H.265 is reported as *limited* (most browsers cannot play it over WebRTC). Users are advised to
set the sub-stream to H.264.

Vendor templates: Hikvision, Dahua / CP Plus / Imou, Uniview, Axis, TP-Link (Tapo/VIGI), Hanwha,
custom path. They are starting points; the test confirms them.

## Credentials

AES-256-GCM with versioned keys, bound to `camera:<tenant>:<camera>` as additional data, so a
ciphertext copied to another row or tenant fails to decrypt. They are never returned by any API
response (tests assert this). They are sent only:

* to the gateway, inside the source URL of a **direct** camera (gateway control API, internal network);
* to the **owning** Edge device in its `/config` response, over HTTPS.

A pasted `rtsp://user:pass@…` URL is split in the browser; the path column refuses user info by
database constraint.

## Plan limits

Adding a camera takes a per-tenant advisory lock, then counts live cameras against
`current_subscriptions.total_camera_limit` (plan limit + extra cameras, editable by the Super Admin).
The subscription must be `active` or `trialing`. Nothing is hard-coded.

## Live playback

1. The browser asks `POST /api/tenant/cameras/:id/playback {stream: "sub"|"main"}`.
2. The API checks the user may see the camera (Client Admins and `cameras.manage` users: all cameras; everyone else: cameras granted to them),
   and returns a WHEP URL and a token `v1.<payload>.<HMAC-SHA256>`, which is bound to path, user and
   tenant. The token must be used within 120 s and caps the session at 30 min. For Edge cameras, asking for
   `main` flags it as wanted for 3 minutes; the agent starts that relay within about 5 s.
3. The browser does WHEP with `Authorization: Bearer <token>`.
4. MediaMTX calls `POST /api/internal/media/auth?key=…`. The hook verifies the token, then **re-checks the
   database** (camera exists, tenant active, user active, grant still present) and answers with
   `expireAt`, so the gateway ends the session at the cap.
5. The player reconnects with backoff and fetches a new token each time, so revoking access or
   suspending a tenant stops video at the next reconnect or cap.

Publishing is allowed only for user `edge` with a valid device token, onto paths of cameras that
device owns. Gateway API access needs the service credentials. Everything else is refused.

`/api/internal/*` is not proxied by the web app (see `next.config.ts`) and must not be exposed by
the reverse proxy.

## Health

Every direct camera is probed about once a minute by the worker. Edge cameras are probed by their agent, which reports with `POST /api/edge/v1/health`.

| Result | Status |
|---|---|
| success, ≤ 1 failure in the last 5 checks | online |
| success, ≥ 2 failures in the last 5 checks | unstable |
| unreachable / timeout / network / DNS: 1st consecutive failure | unstable |
| the same, 2nd+ consecutive failure | offline |
| login rejected | login failed (`auth_failed`) |
| any other failure (stream not found, no video, unsupported codec, …) | error |
| Edge device silent for 3 min | counted as an unreachable check (`edge_offline`) each sweep, so offline after two sweeps |

The health dashboard shows counts, status per branch, the last 30 checks per camera, uptime over
24 h / 7 days, latency and Edge devices. Status colour is always paired with a text label.

## Importing an NVR / DVR (many channels at once)

**Cameras → Import from NVR** adds several channels of one recorder in a single step. It works with Dahua
(and CP Plus or Imou, which use Dahua firmware), Hikvision and Uniview recorders. You enter the recorder's
address and login once, pick the channels and give them names if you want to.

* `POST /api/tenant/cameras/nvr-import` accepts up to 64 channels per request and needs `cameras.manage`. Each
  channel becomes its own camera with protocol `nvr_channel`, the tag `nvr`, its own encrypted copy of the
  credentials and the brand's stream paths. For Dahua these are `/cam/realmonitor?channel=N&subtype=0`
  (main) and `…&subtype=1` (sub).
* **Direct mode:** the address passes the SSRF check once. The cloud then tests every channel (4 at a time).
  Working channels are added. Channels with no camera or a rejected login are listed with the reason and are
  not added.
* **Edge mode:** channels are added straight away, and the site's Edge device tests them on the LAN.
* Channels already in Lensmon (same host, port, brand and channel) are skipped. Running the import again after
  a fix only adds the missing ones.
* **The plan limit is all-or-nothing.** If the selection does not fit in the remaining cameras, nothing is added
  and the response is 409 `camera_limit_reached`, with the free count. The screen warns about this before
  sending.
* There is one audit entry, `camera.nvr_imported`, with the counts and channel numbers and no credentials.
* Tests: `apps/api/test/nvr-import.test.ts`.

### Connecting a Dahua NVR seen in SmartPSS Lite

1. **Find the recorder's IP.** In SmartPSS Lite open **Devices**: the IP column (often `192.168.1.108`).
   Note how many channels it shows.
2. **Create a view-only user on the NVR** (Main Menu → Account), so Lensmon never holds the admin password.
   Use that login in Lensmon. Never send it in chat or email.
3. **Set the sub-stream of each channel to H.264 with no "smart codec"** (Main Menu → Camera → Encode → Sub
   Stream). 704×576 at 10–15 fps is enough.
4. **Run the Edge agent on a computer at the site.** The PC that runs SmartPSS works: it must stay on and be on the
   same network as the NVR. In Lensmon go to **Cameras → Edge devices → Add**, then run the `docker run` command
   below with the enrolment code.
5. **Cameras → Import from NVR:** choose that Edge device, brand **Dahua**, the NVR IP, port 554, the channel
   count, then pick and name the channels.
6. Within about a minute each channel shows Online, or a reason such as "login rejected" or "no camera on this
   channel". A channel that is red in SmartPSS will also be offline in Lensmon.

RTSP port 554 must be enabled on the NVR (Main Menu → Network → Port). Nothing has to be opened on the router:
the Edge agent connects outward.

## Edge agent

```bash
docker run -d --name lensmon-edge --restart unless-stopped --network host \
  -e LENSMON_API_URL=https://app.example.com \
  -e LENSMON_ENROLL_CODE=LM-XXXX-XXXX-XXXX \
  -v lensmon-edge:/data lensmon-edge:1.0.0
```

* Enrolment code: shown once, single use, 24 h expiry, stored as SHA-256. It is exchanged for a device token
  (`lmedge_…`, stored as SHA-256 on the server and in a 0600 file on the device).
* Polls `/config` every 30 s, `/demand` every 5 s, reports health every 60 s.
* The sub-stream relays continuously. The main stream relays only while someone is watching it, or for 3 min after
  it was requested.
* Revoking the device in the UI invalidates its token at once. It can no longer publish or
  fetch credentials.
* `https` is required for the API URL except `localhost`.
* Node.js 20+ and ffmpeg without Docker: `node lensmon-edge.mjs enroll --api … --code …`, then
  `node lensmon-edge.mjs run`.

### Windows PC (no Docker)

For a site where the Edge agent runs on the Windows PC that already runs SmartPSS or iVMS. The enrolment window
on **Cameras → Edge devices** shows these steps with the real API address and code filled in.

1. Install Node.js 22 LTS and ffmpeg (`C:\ffmpeg\bin\ffmpeg.exe`).
2. Download `lensmon-edge.mjs` (served by the web app at `/downloads/lensmon-edge.mjs`) into `C:\LensmonEdge`.
3. Enrol from an administrator PowerShell with `LENSMON_DATA_DIR=C:\LensmonEdge\data`. Then restrict that folder
   to SYSTEM and Administrators with `icacls`, because it holds the device key.
4. Save `run-edge.cmd`. It sets `LENSMON_DATA_DIR` and `FFMPEG_PATH`, runs the agent, and restarts it after 10 s if it
   stops. The pause uses `ping`, because `timeout` fails without a console.
5. Register a scheduled task that runs at start-up as SYSTEM (`schtasks /SC ONSTART /RU SYSTEM`), and start it.
6. The commands in step 5 also keep the PC running: without them Windows stops a scheduled task after 3 days, does not start it on
   battery, and may put the PC to sleep. Keep the PC plugged in. A UPS is recommended. The log is `C:\LensmonEdge\data\edge.log`.

Agent details for Windows:
* It uses `os.homedir()` when `LENSMON_DATA_DIR` is not set.
* It stops cleanly on Ctrl+C and Ctrl+Break.
* It relies on Windows folder permissions to protect the key, because Unix file modes do not apply.
* The bundle is built by `pnpm edge:bundle` (development) and by the web image's `edge` stage (production).

**Not yet verified:** these steps have not been run on a real Windows PC. On Linux, the downloaded bundle was
checked to enrol with `LENSMON_DATA_DIR` and to save its key with mode 0600.

## Camera encoder settings
- **Turn off B-frames** (sometimes called "smart codec", "H.264+", or a "high" profile with
  B-frames) on the stream used for live view. Browsers cannot play H.264 with B-frames over WebRTC:
  the gateway closes the session and the player keeps reconnecting.
- The sub-stream is also what AI analyses. 704×576 at 10–15 fps is right; below 480 lines Lensmon reports low resolution. Clips use it too (docs/monitoring.md).
- H.265 cameras: live view needs a browser with H.265 WebRTC support. Use H.264 for the sub-stream.

## What was verified, and what was not

Verified in the lab (MediaMTX built from source, an ffmpeg test-pattern "camera" served by a
second MediaMTX in `infra/lab/camera-sim.yml`, the real Edge agent, a real browser):

* Edge enrolment → camera added → agent probed it (H.264 1280×720) → status online.
* Sub-stream live in the grid over WebRTC, and the full-quality stream started on demand. In both cases the video
  was advancing in headless Chromium.
* A viewer cannot get playback without a grant, can watch once granted, and loses access when the grant is
  removed.
* Wizard refuses a private address in direct mode.
* 116 API tests, including probing against the simulator and hook/token/RLS tests.
* NVR import: 10 API tests with a fake prober (working, empty and wrong-login channels, re-import, plan limit,
  SSRF, Edge mode, permissions, tenant isolation), and the import screen driven in a browser against the dev
  stack in Edge mode. No real NVR has been imported yet.

**Not yet verified:**

* Real cameras or NVRs: Hikvision, Dahua and the others are implemented from vendor documentation only. This needs the
  owner's devices (**field test blocked on the owner**).
* WebRTC across NAT on the public internet. That needs a TURN server for viewers behind strict NATs
  (see deployment).
* Docker images were written but not built (no Docker daemon in the build environment).
* RTSPS (encrypted ingest) is supported by MediaMTX but not enabled in the default config.

## Cameras stopped

`apps/api/src/workers/outages.ts` runs with the health sweep. When an active camera has sent no working video for the chosen time (3, 5, 10 or 30 minutes;
5 by default), or its AI has stopped, each person who looks after it gets one message per location: in the app, on their phone if they turned on
phone alerts, and by email if the plan has it. A second message follows after an hour, and one more when the video is back and steady for 3 minutes.
Camera health shows the last 30 days and the setting. If the whole Lensmon server is down it cannot send this message; use the outside monitor
in `docs/operations/monitoring.md` for that.
