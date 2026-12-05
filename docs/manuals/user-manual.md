# User Manual (Client Admins and Viewers)

## Signing in
Your administrator (or Lensmon AI) sends you an invitation email. Open the link, choose a password
(at least 10 characters, using three of: lowercase, uppercase, numbers, symbols) and sign in at `/login`.
Forgot your password? Use **Forgot password?** on the sign-in page; the link is valid for 30 minutes.
After 5 wrong attempts your account locks for 15 minutes.

## Roles
| | Client Admin | Viewer |
|---|---|---|
| Dashboard | ✔ | ✔ (authorised cameras only) |
| Branches | Manage | View |
| Users & access | ✔ | – |
| Subscription & billing | ✔ | Only if granted |
| Company profile | Edit | View |
| Activity log | ✔ | – |

Admins can give a Viewer extra permissions: manage alerts, configure cameras, view billing, or
raise support tickets.

## Dashboard
Shows camera counts, alerts, AI activity, your plan and camera usage. Charts fill in from real
camera health checks and AI detections. Until cameras are connected they say so, rather than
showing sample data.

## Branches
Add each site (store, office, warehouse). Cameras are assigned to branches. A branch with cameras
can't be deleted until its cameras are moved.

## Users & access (Client Admin)
**Invite user**: choose Viewer or Client Admin and any extra permissions. Edit roles, disable or
remove users. Your company always keeps at least one active Client Admin, and you can't change your
own role.

## Cameras (Client Admin, or viewers given "Configure cameras")
**Cameras on the site's own network (most CCTV cameras and NVRs)** connect through a **Lensmon Edge
device**: any always-on 64-bit Linux computer at the site with Docker.
1. **Cameras → Edge devices → Add Edge device**, choose the branch, and copy the command shown. The code
   works once and expires in 24 hours.
2. Run the command on the site computer. The device shows **Online** within a minute.
3. **Cameras → Add camera**: name, branch, choose *Through a Lensmon Edge device*, then the brand,
   the camera's local IP (e.g. `192.168.1.64`), the channel and the camera's username and password. You can
   also paste a full `rtsp://` address. The Edge device tests the camera within about a minute.

**Cameras with a public address** can be connected *directly*. The connection is tested before saving,
and private addresses are refused.

If a test fails, the message says why: wrong password, wrong stream path, camera unreachable, or an
unsupported video format (set the camera's sub-stream to **H.264**). The number of cameras you can
add depends on your plan; the meter on the Cameras page shows how many are used.

## Live monitoring
Choose a 1, 4, 9 or 16 camera grid (remembered on this browser), filter by branch, favourites or online
cameras, and page through. Grid tiles use the camera's lower-quality stream; full screen on a tile, or
the camera's own page, switches to full quality. **Full-screen wall** shows the whole grid. Video
reconnects by itself if the connection drops.

## Camera health
Each camera is checked about once a minute. **Online**, **Unstable** (recent checks failing),
**Offline**, **Login failed** and **Error** are always shown with their name, not just a colour. The
page shows the last 30 checks, uptime over 24 hours and 7 days, and the Edge devices.

## Viewer camera access (Client Admin)
**Users & access → camera icon** next to a viewer: tick the cameras they may watch. They see only
those cameras, and losing access stops their live video at the next reconnect.

## Coming in later phases
AI rules and alerts (Phase 4); online payment and invoices (Phase 5); reports and support tickets
(Phase 6). These appear greyed out in the menu with their phase until they are available.
