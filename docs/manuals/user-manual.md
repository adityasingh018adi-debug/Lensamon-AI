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

## Two-factor sign-in
Settings → **Two-factor sign-in → Turn on**:
1. Enter your password.
2. Scan the QR code with an authenticator app (Google Authenticator, Microsoft Authenticator,
   1Password, …).
3. Type the 6-digit code.
4. Save the 10 **recovery codes**. Each works once if you lose your phone.

After that, sign-in asks for a code after your password. If your company requires 2FA, you are
asked to set it up before you can continue. Lost your phone? Use a recovery code, or ask your
Client Admin to reset your 2FA.

**Your data.** Settings → *Download my data* gives you a ZIP of your account, sign-ins,
notifications and actions.

## Privacy & security (Client Admin)
- **Require two-factor sign-in for everyone.** Turn on 2FA for yourself first. Then each user
  without it is asked to set it up at their next request.
- **Download company data.** A ZIP of your company's records: users, cameras, rules, alerts,
  reports data, tickets, billing and the audit log. Passwords and camera credentials are never
  included. Limited to 3 per hour.
- **Retention.** Shows how long each kind of data is kept.
- **Delete company account.** Type your company name to send the request. Lensmon AI staff will
  contact you to confirm. Invoices and payment records are kept as the law requires.
- Users & access → **Reset 2FA** for a user who lost their phone. This signs them out, and they
  set it up again.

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

**Changing a recorder's password.** Press **Recorder password** on the Cameras page and save the new password there **first**, for all of that
recorder's cameras together. Then set the same password on the recorder. In this order Lensmon does not keep trying the old password, which
could lock the recorder's user. The cameras come back by themselves, usually within 10 minutes.

## Commands and voice (Overview)
Type, or tap the microphone and speak in English: "Open hot kitchen camera 2", "Check all cameras", "Open alerts", "How many cameras are offline", "Tell Ravi to clean the floor", "Take photos of all cameras".
Cameras are found by their **name**, so give them names you would say: Cameras → a camera → **Edit**. Tasks and photos are only made after you confirm. It cannot delete or switch off anything.
Your browser turns speech into text, in some browsers with its maker's service (for example Google). Lensmon does not receive or store the sound. If the browser has no voice, use the microphone of the phone keyboard.

## Live monitoring
Choose a 1, 4, 9 or 16 camera grid (remembered on this browser), filter by branch, favourites or online
cameras, and page through. Grid tiles use the camera's lower-quality stream; full screen on a tile, or
the camera's own page, switches to full quality. **Full-screen wall** shows the whole grid. Video
reconnects by itself if the connection drops.
Full quality takes a few seconds to start: normal quality shows until then. If full quality cannot play, normal quality stays and the
screen says why. Many browsers cannot play H.265: set the camera's main stream to H.264 in the recorder.

**Camera round.** Press **Check all cameras**. Look at each camera and tap **All OK**, or **Problem**: tap the picture to circle it, write the reason and choose
who fixes it. The next camera opens by itself; the arrows on the video (or the arrow keys) also move between cameras. **Today** lists what was checked. A problem becomes a fix-it task
with the photo, and stays on the camera until the task is closed. Marking a camera OK later does not close its tasks. This is a check by a person, not by AI.

**Standard rules.** Every camera shows a list of what must be right, such as clean floor or cap worn. In the camera round press **OK** or **Not OK** next to each rule; when the last one is OK the camera is saved as All OK. By voice you can say "all OK", "next", "back" or "problem floor is dirty". A person who sets up cameras can
change, add and remove rules, and choose the cameras for each one, under Cameras → **Standard rules**. People check these rules. What AI watches by itself is listed separately under them.

**AI boxes on live video.** Green boxes are people (or vehicles, if you made a vehicle rule), blue areas are watched zones, and red means an alert.
Boxes are about 1 to 2 seconds behind the video. Each camera also says if AI is on, off, starting or not working. Turn the boxes off with **Show AI boxes**.

## Camera health
Each camera is checked about once a minute. **Online**, **Unstable** (recent checks failing),
**Offline**, **Login failed** and **Error** are always shown with their name, not just a colour. The
page shows the last 30 checks, uptime over 24 hours and 7 days, and the Edge devices.

## Viewer camera access (Client Admin)
**Team → camera icon** next to a viewer: tick the cameras they may watch. They see only
those cameras, and losing access stops their live video at the next reconnect.

## AI set-up (Client Admin, or viewers given "Configure cameras")
**Cameras and AI → AI detection** lists every camera with its AI status, active rules and alerts in the last week. The
features your plan includes are shown at the top. Open a camera to set it up:

1. **Draw zones** on the live picture: click **Draw zone** and click the corners of the area
   (3–32 points). Name it and choose:
   - **Watch this area**: rules can use it;
   - **Ignore this area**: nothing there ever raises an alert, for example a busy road.

   A person counts as inside a zone when their feet are inside it.
2. **Add rules.** Pick what to detect:
   - **Person**: anywhere, or only inside a zone.
   - **Vehicle**: optionally only cars, motorcycles, buses or trucks.
   - **Intrusion**: a person enters a restricted zone. Needs a zone.
   - **Loitering**: one person stays longer than the time you set.
   - **Camera tampering**: the camera is covered, turned away or out of focus.
   - **Camera view blocked**: part of the picture is blocked by an object.

   Then set:
   - **Must last**: how long the condition must hold before alerting.
   - **Quiet time**: no repeat alert from this rule during this time.
   - **Priority** and **minimum confidence**.
   - **When**: always, or only at certain times (India time). A window like 22:00–06:00 runs
     overnight.
   - **Email**: if your plan includes it.
3. **Turn on AI analysis.** Within about a minute the status changes to *Analysing* and shows the
   frames analysed per second. If it shows *Problem*, the message says why, for example that the
   camera is not sending video.

Rule types your plan does not include are shown but cannot be chosen.

**Quick set-up** (open a camera, then **AI analysis**):
- **Danger zone**: draw it on the floor. You get an alert when a person steps in.
- **Keep machine clear**: draw it tightly around the machine top while it is empty. You get an alert when something is left there for about 3 minutes.
- **Cleanliness check**: draw it around a clean table or floor. You get an alert when it no longer looks like the clean photo.

Choose **Kitchen** or **Hotel** first. Each check asks for what it needs: number of people, minutes, or hours of the day.

| Kitchen | Hotel |
|---|---|
| Danger zone | Reception without staff |
| Keep machine clear | Queue at reception (also buffet or lift) |
| Cleanliness check | Pool closed hours |
| Station without staff | Staff-only area |
| Too long in cold room | Fire exit clear |
| Entry after closing | Table or lobby reset |
| Too many people | Vehicle blocks entrance |
| Keep exit clear | |

- **Without staff / too many people / too long** count people. AI does not know who they are or if they are staff or guests, so draw a staff
  area where guests do not stand. It often counts too few people in a crowd: set a lower number.
- Lost video never counts as "nobody there"; the camera's offline message covers that.
- These are extra checks. They do not replace a fire alarm, a cold-room alarm button or a lifeguard.
- Never put cameras in toilets, changing rooms or guest rooms.

**Keep clear**, **Cleanliness**, **Fire exit** and **Table or lobby reset** compare the camera with a photo taken when you press Save, so the area must be clear, clean and with nobody in it. Look at the photo with
**See approved photo**, and use **Take again** after moving equipment or the camera. They show that something looks different, not what it is, and
can miss thin dirt. During normal work a busy table always looks different: set the rule's times to when it should be clean.

## AI alerts
**AI alerts** shows alerts from cameras you can see, newest first.
- The tiles show alerts needing attention, open critical and high alerts, new today, and the share
  of reviewed alerts marked as false alarms over the last 30 days.
- You can filter by status, priority, type, camera and review result.
- Repeat detections of the same rule on the same camera are grouped into one alert, with a count.
  After a quiet period (30 minutes by default) a new alert starts.

Open an alert to see:
- the evidence snapshot, with the zone and the detected object marked;
- every detection, with its confidence and model;
- the activity history.

Users who may manage alerts can:
- **Acknowledge**;
- **Resolve** or **Dismiss**, with an optional note;
- answer **"Was this a real event?"** with *Yes* or *No, false alarm*. A false alarm also closes
  the alert. Your answers measure accuracy;
- **comment**;
- **Reopen**.

Snapshots are deleted after the retention period; the alert itself is kept.

An AI detection is a prompt to check the camera, not proof that something happened. Lensmon AI does
not recognise faces or identify people.

## Notifications
The **bell** at the top shows new alerts for cameras you can see. Opening an alert marks it as read.

**Settings → Alert emails** chooses which priorities are emailed to you, or *Never*. Email needs:
- the rule to have email turned on;
- your company's plan to include email alerts.

### Phone alerts
Settings → **Phone alerts** → **Turn on for this device**, allow notifications, then **Send a test**. Do this once on each phone.
- **Android:** use Chrome. **Install the app** puts Lensmon on the home screen (optional).
- **iPhone (iOS 16.4 or newer):** in Safari tap Share → **Add to Home Screen**, open Lensmon from the new icon, then turn alerts on.
- Choose the lowest camera alert priority to send. Tasks, late reminders and alerts given to you are always sent.
- Signing out, or changing your password on another device, turns alerts off on that phone.

### Morning summary
Yesterday in one message: checks passed, problems, missed checks, alerts, tasks and offline cameras. Client Admins get it at 08:00; anyone can choose their own time, or turn it on or off, under Settings → **Morning summary**. It comes in the app, on phones with alerts on, and by email when the plan includes it. **Daily summary** in the menu shows any day.

## Fix-it tasks
A problem becomes a job with a person, a finish time and a photo of the finished work.
1. Create it with **New task**, from a camera alert (**Create task**), or from a failed checklist item, temperature (**Fix it**) or photo check.
2. The person gets a message, does the work and taps **Finished**, with a photo when it is needed.
3. A manager, or whoever gave the task, taps **Fixed, close it** or **Send back** with a reason. Only managers can approve their own work.
4. When the time passes, the person and whoever gave the task get one reminder. Managers get it when nobody has the task.

Viewers can only look. Everyone sees only tasks of their own locations and cameras. Photos follow the food safety photo storage period (24 hours unless changed); the task and its history stay.

## Subscription & billing (Client Admin, or viewers given "View billing")
- **Pay or renew.** Pick a plan and billing cycle (monthly, quarterly or yearly). Add extra cameras
  if your plan offers them, and enter a coupon if you have one. Check the quote, which shows the GST,
  then press **Pay**. Razorpay opens: pay by UPI, card or net banking. Lensmon AI never sees your
  card details.
- **No automatic renewal.** We email you 7 days and 1 day before your paid period ends. A renewal
  starts where the current period ends, so paying early loses nothing.
- **Upgrades** start at once, with credit for the unused days of your current plan.
- **Smaller plans, fewer cameras, shorter cycles.** These are scheduled for the end of the period;
  you can cancel a scheduled change.
- **If a renewal is missed.**
  - For a grace period (usually 7 days), live view and AI alerts keep working.
  - After that, the service is suspended until you pay.
  - Your cameras, settings and history are kept.
- **Billing details.** Your legal name, GSTIN and state are printed on your invoices. Add your GSTIN
  to claim input tax credit.
- **Invoices.** Open one to print it or save it as PDF.
- **Online payment not set up.** If the page says so, contact Lensmon AI; they can record a bank
  transfer for you.

## Reports
- **Opening.** Menu → **Reports → Analytics**. Choose a period (up to 12 months, or custom dates), and
  optionally a branch or camera.
- **What it shows.**
  - Key figures: alerts, camera uptime, outages, AI events, how fast alerts are acknowledged, and
    false alarms.
  - Charts per day. Hover a bar for details, or press **Show table** for the numbers.
- **Viewers** see only the cameras shared with them.
- **Usage.** Company-wide usage is shown to Client Admins (and viewers with the billing permission).
- **Uptime** is the share of health checks that found a camera online. An **outage** is a camera
  going offline. Health and AI figures are updated every 10 minutes; alerts are always current.
- **History.** Click a branch or camera name for its history. A camera's history also lists its
  status changes for the last 30 days.
- **Download** the summary, the alert log or camera uptime as **PDF**, **Excel** or **CSV**.
  Times are India time. In the PDF, names written in non-Latin scripts show as "?"; Excel and CSV
  keep them.

## Support (Client Admin, or viewers given "Support")
- **New ticket.** Menu → **Support** → **New ticket**. Pick a category and priority, and describe
  the problem (camera, branch, when it started). Never send camera passwords.
- **Replies.** Lensmon AI replies by email and on the ticket. "Waiting for your reply" means they
  need something from you. Replying to a resolved ticket reopens it. **Close ticket** when done; a
  closed ticket cannot be reopened, so open a new one instead.

## Kitchen hygiene

Open **Kitchen hygiene** in the menu. Your team marks every result. This section does not use AI.

**First time (Client Admin):** press **Set up**, then **Add ready-made list**. Change the tasks, times and
temperature limits to match your own food-safety plan. Under **Camera photos**, press **Set many cameras**, tick the
kitchen cameras and save. Tell your staff that cameras take these photos. To let a supervisor fill in the checks, give them
the permission **Fill in kitchen hygiene** in **Team**, and access to at least one camera in that branch.

**More ready-made lists:** in **Set up**, press **Add this list** for *More kitchen food safety* (receiving, storage, allergens, oil, safety) or *Hotel*
(lobby, rooms, restrooms, buffet, pool, linen, fire exits). They are added to your own list. Delete tasks you do not need.

**Every day:**
- **Checklist:** press **Fill in**, choose **Done** or **Problem**, and add a photo if needed.
- **Temperatures:** press **Record** and type the number. If it is outside the limit, write what you did about it.
  Client Admins get a message. Readings cannot be edited; add a new one with a note if you made a mistake.
- **Photos from all cameras:** one press takes a photo from every camera chosen in **Set up**.
- **Photo checks:** open each photo and mark it **OK**, or choose what is wrong and press **Mark Problem**.

A task or reading more than 30 minutes late shows as **Missed**. You can still fill it in that day; it is marked late.
If a camera was not sending video, the photo shows as **not taken**.

**Report:** press **Daily report (PDF)** for one day with results and photos. Client Admins also get a short
summary of the day before at 7 am. Hygiene photos are deleted after 24 hours unless
you choose a longer time in **Set up**; the results stay. Download the PDF first if you need the photos.
