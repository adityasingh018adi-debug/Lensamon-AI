# BHIWANDI pilot plan

Status: **draft**. The owner answered some questions on 2026-12-25 (section 9). Both tracks go ahead. Nothing has been connected yet.

The site is known only from one SmartPSS Lite screenshot: a Dahua NVR with about 20 channels ("IPC" and
Channel10–21), one channel offline, and a night view of a truck yard. Everything else below is a proposal to
confirm on site.

## 1. Goals

The pilot has two tracks:

| Track | What it proves | Needs new cameras? | Can start |
|---|---|---|---|
| **A. Field test on the existing cameras** | Lensmon works with a real Dahua NVR, and how well person/vehicle detection, intrusion and tamper work on real footage, **including night/IR**. This clears the "field test blocked on the owner" items in `cameras-and-video.md` and `ai-evaluation.md`. | No | As soon as an Edge PC is ready |
| **B. PPE and handwashing data** | Collects the consented, labelled footage the PPE and hand-hygiene models need (`05-ppe-and-hygiene-plan.md`, stages P1–P2) | Almost certainly: an entry camera and one camera over each sink | Only if the site has an area where PPE or handwashing rules apply (section 9, question 1) |

**Both tracks run at BHIWANDI.** The owner confirmed the site has a production area with hygiene rules, and a
night shift. The truck-yard cameras cannot see masks, hairnets, gloves or hand movements, so Track B uses new
cameras at that area's entry and sinks. Where the sinks are is still to be found on the site walk-through.

## 2. What the site needs

| Item | Detail |
|---|---|
| **Edge PC** | **The SmartPSS PC** (Windows). Always on, wired to the same network as the NVR, and on a UPS. Use the "Windows PC" steps on the enrolment screen. It needs Docker, or Node.js 20+ and ffmpeg (`cameras-and-video.md`, "Edge agent"). |
| **Upload bandwidth** (unknown, measure first) | Run a speed test (for example speedtest.net or fast.com, "upload" figure) on the Edge PC itself, three times: morning, evening and during the night shift. Use the **lowest** result. Each camera's sub-stream is about 0.3–1 Mbps and is sent continuously, so 20 cameras need roughly **6–20 Mbps of constant upload**. Measure the line first. If it is short, lower the sub-stream to 704×576 at 10 fps and about 384–512 kbps, or connect the cameras in stages (below). The NVR import screen shows the estimate for the channels selected. |
| **NVR settings** | A view-only user for Lensmon. RTSP enabled on port 554. Each channel's sub-stream set to H.264 with smart codec off, 704×576, 10–15 fps. |
| **Plan** | A pilot subscription that covers the cameras connected (Super Admin → Clients). PPE / hand-hygiene features are not added until those modules are released. |
| **Track B cameras** | One at the entry to the production or clean area, at head height, 2–4 m from the door. One directly above or in front of each sink in use, showing both hands and the tap. Any 2 MP IP camera that the NVR records works. Its sub-stream must reach 704×576 at 10–15 fps in H.264. |

### Connecting all cameras (owner's choice)

The owner wants all cameras connected. With about 20 existing channels plus the Track B cameras (about 22–24),
the constant upload needed is:

| Sub-stream bitrate per camera | Upload needed for ~24 cameras | Note |
|---|---|---|
| 1 Mbps (typical default) | ~24 Mbps | Often more than a business line's upload |
| 512 kbps (704×576, 10–15 fps) | ~12 Mbps | Recommended setting |
| 384 kbps (704×576, 10 fps) | ~9 Mbps | Still fine for live view and AI |

Keep at least 30% of the measured upload free for other site use. If the line still cannot carry all cameras:
1. connect the Track B cameras (entry and sinks) and the gate and restricted-area cameras first;
2. add the rest a few at a time, watching the Camera health page for "unstable".
The Lensmon plan must also cover every connected camera.

## 3. Privacy and consent (before any recording for training)

Track A uses footage only live, inside the product, under the customer's normal CCTV purpose. **Track B keeps
footage for training**, which is a new purpose, so it needs:

1. **Written agreement from the owner** for the purpose, the cameras, the dates and the retention period. The
   business owner (the person who runs the company) can sign it.
2. **A staff notice** posted at the area and given to staff before recording starts (draft below). The site
   should provide Hindi and Marathi versions.
3. **CCTV signage** at the area.
4. **Retention:** training clips are kept on the approved labelling storage only. They are deleted 90 days after
   the module's evaluation report is published, or earlier if the owner asks. Lensmon holds no names or employee
   numbers.
5. **Legal review:** the drafts in `docs/legal/` have not been reviewed yet. Have this notice and the agreement
   checked before Track B recording starts.

Draft staff notice:

> **CCTV footage used to improve hygiene checks**
> From [date] to [date], video from the cameras at [production entry / handwashing sinks] will also be used to
> develop automatic checks for hairnets, masks, gloves and handwashing. The footage is not used to identify or
> assess individual staff, no face recognition is used, and clips are deleted [retention]. Questions or
> objections: [site manager name, contact].

## 4. Timeline

| Week | Track A (existing cameras) | Track B (only if it applies) |
|---|---|---|
| **0: prepare** | Owner answers section 9. Measure upload speed. Pick the Edge PC. Create the NVR view-only user. Pilot plan assigned. | Site walk-through: list entries, sinks and work tables. Agree camera positions. Consent agreement and staff notice drafted. |
| **1: connect** | Install the Edge agent. **Cameras → Import from NVR** (Dahua, NVR IP, port 554). Check every channel shows Online, and record which do not and why. Mark each camera in **PPE & hygiene readiness**. | Install entry and sink cameras on the NVR. Check them in the readiness page: target "Suitable", plus framing checked by eye. |
| **2–3: baseline** (include the night shift) | Turn on AI for the cameras that matter (gate, yard, restricted areas). Draw zones, add intrusion, loitering and tamper rules. Staff mark every alert as real or false. **Walk tests** (section 5) by day and by night. | Staff notice posted and consent signed. Then start recording sink and entry clips at the camera's sub-stream resolution. |
| **4–6** | Keep running. Weekly review of false alarms per camera and of missed walk-test events. Tune thresholds once and record the changes. | Keep recording across all shifts, including night shift if it exists. Labelling starts (`ai-labelling-guide.md`). |
| **6** | **Track A report** (section 6) added to `ai-evaluation.md`. | Count labelled examples against the targets in plan section 6. |
| **7+** | Decide which cameras stay on and at what plan. | Model work (stages P3–P4) once enough data exists. |

## 5. Walk tests for Track A

A staff member does scripted actions at known times. Each one is logged on a sheet: time, camera, action. Lensmon's
alerts are then compared against the sheet.

| Test | Times | Done |
|---|---|---|
| Walk into a restricted zone and stay 10 s | 10 by day, 10 at night | Per intrusion rule |
| Stand still in a zone longer than the loitering time | 5 by day, 5 at night | Per loitering rule |
| Walk past a zone without entering | 10 | Should **not** alert |
| Cover a camera with a cloth for 30 s; turn one away | 3 each | Tamper rules |
| Truck in or out of the yard | Natural traffic, counted from the recording for 2 hours | Vehicle rules |

## 6. Success criteria (Track A)

These are the proposed targets from `ai-evaluation.md` section 5, to be agreed with the owner first. Results are
published honestly even if they miss.

* Connection: every working channel connects. Each one that fails is explained (offline channel, RTSP off,
  codec).
* Camera uptime: at least 95% over the pilot, excluding power cuts at the site, which are logged.
* Intrusion: at least 90% of walk-test intrusions alerted within 10 s, reported **separately for day and
  night**.
* False alarms: at most 2 per camera per day at the default threshold, from the real/false marks in the alerts
  centre.
* Night/IR: if night results miss the targets, the report says so. The product then advises limiting those rules
  to lit areas or daytime until fixed.

Track B has no detection targets in this pilot. Its outputs are the labelled data volumes and the labeller
agreement targets in `ai-labelling-guide.md`.

**One site is not enough to release PPE or hand hygiene.** The plan requires a held-out test site different from
the training site. BHIWANDI can supply training data and a time-split check (different weeks and shifts), but
a second site is still needed before release.

## 7. Roles

| Who | Does |
|---|---|
| Owner | Answers section 9, signs the consent agreement, agrees the success targets |
| Site manager | Access, staff notice, walk-test volunteer, marks alerts as real or false |
| Site IT or electrician | Edge PC, NVR user and settings, installing Track B cameras |
| Lensmon | Edge set-up support, rules and zones, weekly review, labelling lead, the Track A report |

## 8. Risks

| Risk | Mitigation |
|---|---|
| Upload too slow for 20 cameras | Start with fewer cameras; lower the sub-stream bitrate (section 2) |
| Power or internet cuts | Edge PC on a UPS. Outages are logged and excluded from the uptime figure. |
| RTSP disabled or old NVR firmware | Turn on RTSP on the NVR; check firmware before week 1 |
| Night glare from truck headlights or IR reflection | Measured in walk tests. Exclude glare areas with ignore zones. |
| Staff concern about recording | Notice in local languages, no face recognition, a named contact, retention limit |
| Site has no PPE or hygiene area | Run Track B at another site |

## 9. Questions for the owner

| # | Question | Answer (2026-12-25) | Next step |
|---|---|---|---|
| 1 | Is there a production area with hygiene rules? Where are the sinks? | **Yes.** Sink locations not given. | Find the sinks and entries on the week-0 walk-through, and photograph each spot |
| 2 | Upload speed? | **Not known** | Speed test on the Edge PC, three times a day (section 2) |
| 3 | Which PC can run the Edge agent around the clock? | **Yes, the SmartPSS PC** (taken from the owner's "yes"; confirm on site) | Follow the Windows steps on the Edge device enrolment screen. Set Sleep to Never and put the PC on a UPS. |
| 4 | Who signs the consent agreement, and who is the staff contact? | **Not known** | The business owner signs. Name a staff contact for each shift (a supervisor) for the notice. |
| 5 | Which cameras matter most? | **All** | Connect all, at 512 kbps sub-streams, in the order in section 2 if the upload is short |
| 6 | Night shift? | **Yes** | Walk tests and Track B recording cover the night shift too |

## 10. Hosting

The owner has a domain and a Hostinger account (2026-12-25). The pilot server is a Hostinger VPS, set up with
`../operations/hostinger-vps.md` (KVM 4 at least; KVM 8 for AI on all cameras). Next: buy the VPS, add the
`app` and `video` DNS records, then follow that guide.

**Update (2026-12-25):** for now the server is the owner's Windows laptop, reached through Tailscale
(`../operations/windows-pc-server.md`, layout B). The Edge agent runs on the SmartPSS PC at BHIWANDI, also on
Tailscale, so camera video uses the site's upload. The VPS (`app.lensmonai.com`) comes later.
