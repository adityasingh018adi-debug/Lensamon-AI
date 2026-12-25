# BHIWANDI pilot plan

Status: **draft, waiting for the owner's answers in section 9**. Nothing has been connected yet.

The site is known only from one SmartPSS Lite screenshot: a Dahua NVR with about 20 channels ("IPC" and
Channel10–21), one channel offline, and a night view of a truck yard. Everything else below is a proposal to
confirm on site.

## 1. Goals

The pilot has two tracks:

| Track | What it proves | Needs new cameras? | Can start |
|---|---|---|---|
| **A. Field test on the existing cameras** | Lensmon works with a real Dahua NVR, and how well person/vehicle detection, intrusion and tamper work on real footage, **including night/IR**. This clears the "field test blocked on the owner" items in `cameras-and-video.md` and `ai-evaluation.md`. | No | As soon as an Edge PC is ready |
| **B. PPE and handwashing data** | Collects the consented, labelled footage the PPE and hand-hygiene models need (`05-ppe-and-hygiene-plan.md`, stages P1–P2) | Almost certainly: an entry camera and one camera over each sink | Only if the site has an area where PPE or handwashing rules apply (section 9, question 1) |

Track B depends on the site. The truck-yard cameras cannot see masks, hairnets, gloves or hand movements. If
BHIWANDI is mainly a warehouse or yard with no food, pharma or clean area, Track B should run at a different site,
and BHIWANDI does Track A only.

## 2. What the site needs

| Item | Detail |
|---|---|
| **Edge PC** | Always on, wired to the same network as the NVR, and on a UPS. The SmartPSS PC works if it stays on. It needs Docker, or Node.js 20+ and ffmpeg (`cameras-and-video.md`, "Edge agent"). |
| **Upload bandwidth** | Each camera's sub-stream is about 0.3–1 Mbps and is sent continuously, so 20 cameras need roughly **6–20 Mbps of constant upload**. Measure the line first. If it is short, start with the 4–8 most useful cameras, or lower the sub-stream to 704×576 at 10 fps and about 384–512 kbps. |
| **NVR settings** | A view-only user for Lensmon. RTSP enabled on port 554. Each channel's sub-stream set to H.264 with smart codec off, 704×576, 10–15 fps. |
| **Plan** | A pilot subscription that covers the cameras connected (Super Admin → Clients). PPE / hand-hygiene features are not added until those modules are released. |
| **Track B cameras** | One at the entry to the production or clean area, at head height, 2–4 m from the door. One directly above or in front of each sink in use, showing both hands and the tap. Any 2 MP IP camera that the NVR records works. Its sub-stream must reach 704×576 at 10–15 fps in H.264. |

## 3. Privacy and consent (before any recording for training)

Track A uses footage only live, inside the product, under the customer's normal CCTV purpose. **Track B keeps
footage for training**, which is a new purpose, so it needs:

1. **Written agreement from the owner** for the purpose, the cameras, the dates and the retention period.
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
| **2–3: baseline** | Turn on AI for the cameras that matter (gate, yard, restricted areas). Draw zones, add intrusion, loitering and tamper rules. Staff mark every alert as real or false. **Walk tests** (section 5) by day and by night. | Staff notice posted and consent signed. Then start recording sink and entry clips at the camera's sub-stream resolution. |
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

1. What happens at BHIWANDI: warehouse/logistics only, or also food, pharma or another production area with
   hairnet, glove or handwashing rules? Where are the sinks?
2. What is the site's internet upload speed?
3. Which PC can run the Edge agent around the clock?
4. Who can sign the consent agreement for Track B, and who is the staff contact?
5. Which cameras matter most for Track A (gates, yard, stores), if not all 20 can be connected at once?
6. Is there a night shift? Its footage matters for both tracks.
