# All-camera monitoring, video evidence and camera picture settings

Screens: **Live monitoring → All-camera status** (`/app/monitoring`), one page per camera, and the clip on each alert.

## Evidence clips
- When a rule makes a **new** alert, the API answers the AI service with a `clipId`. Later detections of the same open alert do not make another clip.
- The AI service keeps the last 90 seconds of each camera's sub-stream in memory (`/tmp`, at most 48 MB per camera and 768 MB in all), without re-encoding. It cuts 5 s before to 5 s after the event, makes an H.264 MP4 without sound, and sends it in. Shorter clips happen when a camera had just started.
- Stored with tenant, location, camera, rule type, label, confidence, event time, start, length, SHA-256 and status (`waiting`, `ready`, `failed`, `deleted`). The tenant and camera are copied from the alert on the server, never taken from the AI service.
- Deleted after 24 hours by default (1, 3, 7 or 30 days). At most 200 clips per company per day.
- Playback needs `alerts.view` and access to that camera. First view and every download are written to the activity log.

## Picture quality
Measured from live video on AI cameras (one-minute window) and from one photo every 30 minutes on the others; that photo is not kept.
Found: covered, dark, overexposed, flat (fog, steam, grease), blurred, view blocked, camera moved, video that keeps stopping, and height below 480 lines.
Thresholds were set on 128 COCO photos plus their artificially worsened copies: 120 of 136 normal pictures pass, and 118 to 136 of 136 worsened ones are found, depending on the problem. They have **not** been checked on real kitchen cameras.

## Status of each check on each camera (`apps/api/src/ai/capability.ts`)
| Status | Meaning |
|---|---|
| Model unavailable | No model passed its test. Always so for handwashing and unsafe behaviour; for cap, uniform, shoes, gloves and mask until the company's own photos pass |
| Insufficient visibility | Picture problem, too few lines, or people too small (48 px to count, 170 px for clothing) |
| Needs calibration | Area or approved photo missing, camera moved, last test wrong, or mostly false alarms |
| Testing required | Nobody confirmed it on this camera, the test is over 90 days old, or the area changed since |
| Supported | Confirmed, but not running now |
| Active | Running now, and confirmed by a person or by 10 or more marked alerts of which 80% were right |

## Camera picture settings
Brightness, contrast, exposure, WDR and day/night filter over ONVIF Imaging. Only values the camera itself offers are sent, the earlier values are kept for undo, and nothing outside the camera is touched. On a recorder the channel is found by its stream path; if that is not certain nothing is changed.
A rejected login stops every further try at that address for 6 hours (or until the password is updated), so the recorder does not lock the account.
Cameras behind an Edge computer need agent **1.1.0** or newer. Tested against a simulated ONVIF recorder only, **not** on a real Dahua or Hikvision device.

## Public mask photos: tried and rejected (1 January 2027)
Trained on 210 faces and tested on 110 others from an openly licensed set (`HuangYiYang/Face-Mask-Detection-Dataset`, MIT), shrunk to CCTV size. At 30 px: 100% of masks found and 84% of bare faces right. But on 40 heads of people in ordinary COCO scenes, where no mask is expected, it said "mask" for 95% (78% at 15 px). It learned the photo style, not the mask, so it was not added. No suitable open data was found for hairnets, chef caps or kitchen shoes.
