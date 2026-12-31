# Lensmon AI — AI evaluation report (Phase 4)

Last updated: 2026-12-06

> **Summary.** The detector, rule engine, alert grouping and duplicate suppression are built and
> covered by tests, and one end-to-end lab run produced real alerts in the web app. **No accuracy
> figure in this document comes from real CCTV footage.** The figures in section 2 come from a public
> photo set that the model was *trained on*, so they are a sanity check that the code works. They
> are **not** a measure of how Lensmon AI performs on customer cameras, and they must not be used in
> marketing or sales material. The field evaluation (section 5) needs footage from the owner and is
> **blocked**.

## 1. What runs

| Part | Implementation | Licence |
|---|---|---|
| Person / vehicle detector | YOLOX-Tiny ONNX (default). Nano and S are also registered. Official Megvii release 0.1.1rc0; SHA-256 pinned in `services/ai/models/models.json` | Apache-2.0 |
| Runtime | ONNX Runtime (CPU) | MIT |
| Tracking | IoU tracker (`lensmon_ai/tracker.py`), written for this project | Proprietary-Owned |
| Rules | zones, dwell (loitering), minimum duration, cooldown, schedules (`lensmon_ai/rules.py`) | Proprietary-Owned |
| Tamper / view blocked | Classical computer vision, no learned model (`lensmon_ai/tamper.py`): covered, defocused, moved, partly obstructed | Proprietary-Owned |

The service refuses any model file that is not registered with an allowed licence
(`test_unregistered_model_is_refused`), and the API accepts only allowed licences
(`registers only models with an allowed licence`). There is **no facial recognition**, and no
biometric or identity feature of any kind.

Detected classes: person, and vehicle (car, motorcycle, bus, truck; a rule can narrow these).
Bicycles are detected but no rule type uses them yet.

## 2. Detector sanity check: coco128 (NOT an accuracy claim)

- **Dataset:** coco128, the first 128 images of COCO train2017. They contain 254 labelled people
  and 70 labelled vehicles.
- **Why it is optimistic:** these images are part of the training data of the official YOLOX models,
  so the scores are higher than on unseen images. COCO photos are also not CCTV. They have eye-level
  angles, daylight, sharp focus and no IR night footage.
- **What it does show:** the pre-processing, decoding, class merging and thresholds work.
  The output matches the official YOLOX demo on its test image
  (`test_detector_finds_the_objects_in_the_yolox_demo_image`).

**Setup**
- Machine: Intel Xeon @ 2.10 GHz, 4 vCPU, ONNX Runtime CPU, Python 3.13.
- Run with: `python eval/evaluate.py --images … --labels … --models yolox_nano yolox_tiny yolox_s`.
- A detection is correct when it overlaps an unmatched labelled object of the same class with IoU ≥ 0.5.
- "medium+" counts only objects covering at least 1% of the frame. That is roughly a person
  more than about 40 px tall at 640×360.

People, confidence threshold 0.5 (the default in the rule editor):

| Model | Precision | Recall, all sizes | Recall, medium+ | Median CPU time per image |
|---|---|---|---|---|
| YOLOX-Nano (416) | 90.6% | 45.7% | 74.2% | 7 ms |
| **YOLOX-Tiny (416, default)** | 91.8% | 52.8% | 81.2% | 16 ms |
| YOLOX-S (640) | 90.4% | 66.5% | 86.7% | 53 ms |

How to read this:
- Small and distant people are often missed: recall is low across all sizes.
- Recall is much higher for people who are reasonably large in the picture.
- Customers should be told to frame zones so that people appear at a reasonable size.
- YOLOX-S finds more small people for about 3× the CPU.

The full tables are in appendix A: vehicles, and thresholds 0.35, 0.5 and 0.65.

## 3. Rule engine and duplicate suppression (tested)

Unit tests (`services/ai/tests/test_rules.py`, `test_tamper.py`, `test_manager.py`):

- A person must be seen in 2 frames before a rule can fire. It then fires once and stays quiet for
  the cooldown.
- Repeat alerts are allowed after the cooldown expires.
- Minimum duration needs continuous presence. Short gaps are tolerated (2 s, or 2.5 frames at low fps).
- Confidence threshold and vehicle-type filter.
- Zone membership uses the person's feet (bottom-centre of the box). Ignore zones always win.
- Loitering measures how long one tracked person stays.
- Schedules, including overnight windows and the time zone.
- A tamper rule fires only after its minimum duration.
- Editing one rule does not reset the others.
- Tamper analyser:
  - normal frames and lighting changes are not tamper;
  - covered, defocused, moved and obstructed are each detected;
  - covered is detected even before warm-up;
  - the analyser is also checked on one real photo.
- Frame usage is reported as deltas and is not lost when the API is down.

API tests (`apps/api/test/ai.test.ts`, 32 tests). The ones about duplicates and grouping:

- **A retried delivery of the same event is ignored.** Each event carries a client-generated id;
  the database has a unique index on it and inserts use `ON CONFLICT DO NOTHING`.
- **Further events within the grouping window join the same alert, without new notifications.**
- **After a quiet period a new alert starts, and the old one keeps its status.** The window is the
  platform setting `alerts.grouping_window_minutes` (default 30).
- **A reopened alert does not absorb new detections.**
- **Events for disabled or deleted rules, rule types outside the plan, or suspended tenants are refused.**

## 4. Lab end-to-end run (2026-12-06)

- **Setup:** the full stack ran locally (API, worker, web, MediaMTX gateway, Edge agent, AI service).
  The lab camera simulator published a 25-second loop:
  - 10 s of an empty garden, then 15 s with a person standing in it;
  - the source is COCO image 000000000322, with the person inpainted out for the "empty" part;
  - encoded H.264 baseline, 640×480, no B-frames.
- **Script:** `e2e/ai-alerts.cjs` drives the real web app. It draws a zone on the live picture, adds an
  intrusion rule (minimum 2 s, cooldown 10 s) and turns AI on. **12/12 steps passed.** Screenshots
  are in `docs/screenshots/phase4/`.

Results:

| Check | Result |
|---|---|
| Alert raised by the AI service and shown in the alerts centre with its snapshot | Yes |
| Person reappears 25 s later | Joined the same alert (2 detections), no second notification |
| Notification bell, acknowledge / confirm / comment / resolve, activity log | Working |
| Viewer without access to the camera | Sees no alerts; the alert URL returns 404 |
| Event delivery time (frame captured → stored by the API), 24 events | 47 ms average, 76 ms max |
| Detector time per frame while running | 27–45 ms (YOLOX-Tiny, shared 4-vCPU machine) |
| **CPU per camera at 2 frames/s, YOLOX-Tiny** | **≈15% of one core** for the AI process plus ≈1.5% for its ffmpeg reader (one camera, 30 s sample) |

The CPU figure was about 40% of a core before ONNX Runtime thread spinning was turned off
(`session.intra_op.allow_spinning = 0`). That change was made during this run.

**Sizing guidance (estimate, not a load test):**
- Expect very roughly 5–6 cameras per CPU core with YOLOX-Tiny at 2 frames/s, before headroom.
- Plan on 4 cameras per core until the Phase 8 load test measures many cameras at once.

**Not checked in the lab:**
- Email delivery: no SMTP provider was configured. The email queue, retries and preferences are
  covered by the API tests.
- The vehicle, loitering and tamper rules end to end: they are covered by unit tests only.

## 5. Field evaluation (⛔ blocked on the owner)

Precision and recall on real customer-style footage cannot be measured without that footage.
What is needed:

1. **Footage, with consent and a lawful basis.** Use 2–4 hours from cameras like the customers'
   (retail floor, warehouse, gate, parking), including night/IR, rain, and crowded and empty
   periods. Use the cameras' sub-stream resolution. Anyone recognisable must have agreed, or the
   footage must be the owner's own premises with signage.
2. **Labels.** Extract frames at 1 frame/s
   (`ffmpeg -i clip.mp4 -vf fps=1 frames/%05d.jpg`). Label people and vehicles in YOLO format
   (CVAT or Label Studio export it).
3. **Detector score.**
   `python services/ai/eval/evaluate.py --images frames --labels labels --models yolox_tiny yolox_s --dataset-note "…" --out report.md`
4. **Alert score.** Run the clips through the lab set-up with realistic rules. For each rule type,
   count real events against alerts:
   - false alarms per camera per day;
   - missed events;
   - time to alert.
5. **Proposed acceptance targets** (to be agreed with the owner, then published honestly):
   - intrusion: ≥ 90% of real intrusions alerted within 10 s;
   - at most 2 false alarms per camera per day at the default threshold, measured after customers
     mark false alarms in the app. The app already records "Yes, real event" and "False alarm",
     and the alerts centre shows the false-alarm rate for the last 30 days.

Until this is done:
- the product must not state an accuracy figure;
- the web site must only describe what the system detects, not how accurately.

## 5a. Area check: keep clear / cleanliness (`lensmon_ai/area.py`)

Compares a marked area with a photo a camera manager approved. **It is image comparison, not a trained model: it
reports that an area looks different, never that it is dirty or what the item is.**

Measured 2026-12-31 with `eval/evaluate_area.py` on 9 still pictures (kitchens, cold room, warehouse) and one real CCTV clip
(OpenCV `vtest.avi`), with camera noise, JPEG blocks and shake added. **The placed items are synthetic and no customer
camera is included, so this is not a field accuracy claim.**

| Case (alert level 10%) | Areas | Reported as changed |
|---|---|---|
| nothing added, same light | 80 | 0 (0%) |
| nothing added, darker | 80 | 0 (0%) |
| nothing added, brighter | 80 | 0 (0%) |
| nothing added, soft shadow on half of it | 80 | 4 (5%) |
| nothing added, real video, people moving | 40 | 0 (0%) |
| item covering 8% of the area | 80 | 14 (18%) |
| item covering 16% of the area | 80 | 78 (98%) |
| item covering 31% of the area | 80 | 80 (100%) |

- Items covering less than about 10% of the marked area are mostly missed: draw the area tightly around the machine top.
- Thin dirt, grease or stains with low contrast, and dirt the same colour as the surface, will be missed.
- Hard-edged shadows, reflections on wet steel and moved equipment can give false alarms.
- Compared every 10 s using the median of the last minute. With the default 120 s, an alert comes about 2.5 to 3 minutes after an item is left.
- When light or camera position changes too much it reports "cannot compare" and does not alert.

**Closer look at zones.** When a person rule has a zone, the detector also runs on that zone alone, which helps with small
people and cameras looking down. On one real top-down kitchen picture, YOLOX-Tiny found 1 person at 37% in the whole picture and 2
at 82% and 64% in the zone (3 were present). One picture only, so an indication, not a measurement. Each such zone (at most 2 per camera) adds
one detector run per frame, so CPU use for that camera doubles or triples.

## 5b. People count: staff missing, queue, someone too long (`people_count`)

Counts person boxes in a zone (feet or middle of the body inside it) with the same detector. "Fewer than" rules count anyone seen at 35% or more,
so an unsure sighting still means somebody is there; "more than" rules use the rule's own confidence. Lost video restarts the clock.

Measured with `eval/evaluate_count.py` on the 128 COCO128 pictures, one frame each. **These are everyday photos from the set the model was
trained on, so results are optimistic, and no kitchen, hotel or customer camera is included.**

| | YOLOX-Tiny (default) | YOLOX-S |
|---|---|---|
| somebody there, seen as nobody | 1 of 51 | 1 of 51 |
| nobody there, seen as somebody | 3 of 77 | 3 of 77 |
| 4 or more people: counted too few | 8 of 10 | 5 of 10 |
| 4 or more people: average real / counted | 6.3 / 4.7 | 6.3 / 5.7 |

- Good at "is anyone there"; **undercounts crowds**, so queue limits should be set lower than the real number.
- A person hidden by equipment, bending down or seen from straight above can be missed, which gives a false "staff missing". Try it on site first.
- It cannot tell staff from guests.

## 6. Known limitations

- **Small or distant people are often missed** (section 2). Zones should cover areas where people
  appear reasonably large.
- **Night/IR, rain, glare and very crowded scenes have not been evaluated.**
- **Loitering** relies on the tracker keeping one identity. Long occlusions or crowds can split one
  person into two tracks, which delays a loitering alert. They do not create extra alerts.
- **Tamper thresholds** were tuned on synthetic frames and one real photo. Expect to tune them
  per site during the field evaluation.
- **Cameras that send H.264 with B-frames** play fine through the AI service, but browsers cannot
  play them live over WebRTC. The gateway closes the session, so live view keeps reconnecting.
  Turn B-frames off in the camera's encoder settings; see `cameras-and-video.md`.
- Frames are analysed in the cloud from the sub-stream, so analysis needs the camera's stream to
  reach the gateway. On-device (Edge) AI is not built yet.

## Appendix A: full coco128 tables (sanity check only, training-set images)

Images: 128 · labelled people: 254 · labelled vehicles: 70 · threshold = minimum confidence.

### YOLOX-Nano (input 416×416) — median 7 ms, p95 9 ms per image

| Objects | Class | Threshold | Precision | Recall | Correct | False alarms | Missed |
|---|---|---|---|---|---|---|---|
| all | person | 0.35 | 81.5% | 52.0% | 132 | 30 | 122 |
| all | person | 0.5 | 90.6% | 45.7% | 116 | 12 | 138 |
| all | person | 0.65 | 97.1% | 39.4% | 100 | 3 | 154 |
| all | vehicle | 0.35 | 91.3% | 30.0% | 21 | 2 | 49 |
| all | vehicle | 0.5 | 94.7% | 25.7% | 18 | 1 | 52 |
| all | vehicle | 0.65 | 100.0% | 18.6% | 13 | 0 | 57 |
| medium+ | person | 0.35 | 85.6% | 78.9% | 101 | 17 | 27 |
| medium+ | person | 0.5 | 92.2% | 74.2% | 95 | 8 | 33 |
| medium+ | person | 0.65 | 97.8% | 70.3% | 90 | 2 | 38 |
| medium+ | vehicle | 0.35 | 94.7% | 85.7% | 18 | 1 | 3 |
| medium+ | vehicle | 0.5 | 94.1% | 76.2% | 16 | 1 | 5 |
| medium+ | vehicle | 0.65 | 100.0% | 57.1% | 12 | 0 | 9 |

### YOLOX-Tiny (input 416×416, default) — median 16 ms, p95 21 ms per image

| Objects | Class | Threshold | Precision | Recall | Correct | False alarms | Missed |
|---|---|---|---|---|---|---|---|
| all | person | 0.35 | 86.4% | 62.6% | 159 | 25 | 95 |
| all | person | 0.5 | 91.8% | 52.8% | 134 | 12 | 120 |
| all | person | 0.65 | 98.3% | 46.1% | 117 | 2 | 137 |
| all | vehicle | 0.35 | 88.5% | 32.9% | 23 | 3 | 47 |
| all | vehicle | 0.5 | 90.5% | 27.1% | 19 | 2 | 51 |
| all | vehicle | 0.65 | 100.0% | 22.9% | 16 | 0 | 54 |
| medium+ | person | 0.35 | 92.0% | 89.8% | 115 | 10 | 13 |
| medium+ | person | 0.5 | 96.3% | 81.2% | 104 | 4 | 24 |
| medium+ | person | 0.65 | 99.0% | 76.6% | 98 | 1 | 30 |
| medium+ | vehicle | 0.35 | 86.4% | 90.5% | 19 | 3 | 2 |
| medium+ | vehicle | 0.5 | 89.5% | 81.0% | 17 | 2 | 4 |
| medium+ | vehicle | 0.65 | 100.0% | 71.4% | 15 | 0 | 6 |

### YOLOX-S (input 640×640) — median 53 ms, p95 71 ms per image

| Objects | Class | Threshold | Precision | Recall | Correct | False alarms | Missed |
|---|---|---|---|---|---|---|---|
| all | person | 0.35 | 86.8% | 72.4% | 184 | 28 | 70 |
| all | person | 0.5 | 90.4% | 66.5% | 169 | 18 | 85 |
| all | person | 0.65 | 94.6% | 55.5% | 141 | 8 | 113 |
| all | vehicle | 0.35 | 81.2% | 37.1% | 26 | 6 | 44 |
| all | vehicle | 0.5 | 95.7% | 31.4% | 22 | 1 | 48 |
| all | vehicle | 0.65 | 100.0% | 28.6% | 20 | 0 | 50 |
| medium+ | person | 0.35 | 91.5% | 92.2% | 118 | 11 | 10 |
| medium+ | person | 0.5 | 93.3% | 86.7% | 111 | 8 | 17 |
| medium+ | person | 0.65 | 95.3% | 78.9% | 101 | 5 | 27 |
| medium+ | vehicle | 0.35 | 94.7% | 85.7% | 18 | 1 | 3 |
| medium+ | vehicle | 0.5 | 100.0% | 81.0% | 17 | 0 | 4 |
| medium+ | vehicle | 0.65 | 100.0% | 76.2% | 16 | 0 | 5 |

The YOLOX demo test image (`services/ai/tests/data/dog.jpg`) is from the YOLOX repository (Apache-2.0).
The COCO images are not stored in this repository.
