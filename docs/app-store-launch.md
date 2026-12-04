# App Store launch, unlisted — step by step

Written 2026-12-04. Everything to paste is in this file. The background — why
each privacy answer is what it is, the UGC rules — is in
`docs/app-store-review.md`; the demo account is in `demo/README.md`.

**The order matters.** Apple only takes an unlisted request for an app that is
already submitted for review, and an approved app releases itself unless told
not to. So: fill in the listing, set **manual release**, submit, *then* request
unlisted. If the app is approved before the unlisted request is, it simply waits
unreleased.

Already done for you (2026-12-04):

- the "Download on the App Store" badge is off both public pages until there is
  a real listing (parent `ios-port`, not yet deployed — see step 12)
- `ios-port` merged into `main`
- demo device checked: running, online, walkie mode on
- privacy policy, terms and FAQ URLs checked live

---

## 0. Before you start

- **Demo password.** You need the current one for step 8. If App Store Connect
  already has it from TestFlight review, keep it. If you are not sure it still
  works, ask Claude to re-run `provision-demo.mjs` — that prints a new one and
  the old one stops working immediately.
- **The call video** (real walkie, a voice note and a push-to-talk call, ~30s).
  Needed in step 8. Screen-record on the iPhone with the walkie in shot if you
  can.
- **Which build.** Build 22 is what production runs and carries the microphone
  permission. Use it unless you want the nearby-request screens (on test.html
  since 11-23) in the store version — that means a new archive, build 23, which
  only happens on your word.

## 1. App Information  (App Store Connect → your app → General → App Information)

| Field | Value |
|---|---|
| Name | keep the current name (your call, 2026-12-04) |
| Subtitle | `Morse code messenger companion` |
| Primary category | Utilities |
| Secondary category | Lifestyle (optional) |
| Content rights | "Does not contain, show or access third-party content" |

**Age rating** → Edit. Apple's questionnaire was reworked in 2025 (new 13+ / 16+
tiers) and gained new declarations from 2026-11-16, so the wording on screen may
differ from this. Answer honestly:

- violence, horror, mature themes, profanity, gambling, contests, alcohol /
  drugs, sexual content, medical / wellness: **None / No**
- unrestricted web access: **No**
- **messaging / chat / user-generated content: Yes.** People exchange messages.
- in-app controls / parental-style controls, if asked: **Yes** — the account
  holder approves every contact and the messages a device can send
- shared location: **No** (no device has GPS)
- age assurance / age verification: **No**

Whatever rating comes out, accept it rather than answering to steer it.
**Made for Kids: No** — stay out of the Kids Category.

## 2. App Privacy  (General → App Privacy)

Privacy policy URL: `https://app.dotdashdevice.com/privacy.html`

"Do you or your third-party partners collect data?" → **Yes.** For **every** row:
used for **App Functionality** only · **linked** to the user · **not** used for
tracking.

| Category | Type |
|---|---|
| Contact Info | Email Address |
| Contact Info | Name |
| Identifiers | User ID |
| Identifiers | Device ID |
| User Content | Other User Content |
| User Content | Audio Data (already added) |
| Other Data | Other Data Types |

Nothing else — no location, contacts, usage data, diagnostics, health,
financial, browsing or search history. Tracking: **none.** Then **Publish** the
privacy answers (they are published separately from the app).

## 3. Pricing and Availability  (General → Pricing and Availability)

- Price: **Free**
- Availability: **United States only** (add countries later if you ship there)
- App Distribution Method: leave **Public** for now. It becomes **Unlisted**
  when Apple approves the request in step 10 — you do not choose it yourself.

## 4. The version page  (iOS App → 1.0 Prepare for Submission)

**Promotional text** (can be changed any time without review):

> Morse code and pre-written messages from a palm-sized messenger with no screen to scroll. Walkie models add 10-second voice notes and push-to-talk calls.

**Description:**

> Dot Dash is a palm-sized, screen-free messenger. Two buttons, a tiny display, and no camera, web browser or location tracking. It sends Morse code and pre-written messages over Wi-Fi to other Dot Dashes and to phones.
>
> This app is how you set it up and stay in touch:
> • Chat with a Dot Dash from your phone
> • Choose who it can message. Only the app can add a friend
> • Write the pre-written messages it can send
> • Manage its Wi-Fi networks, arcade and points
> • See recent activity and approve new contact requests
>
> Walkie Dot Dash: send voice notes of up to 10 seconds, play the ones it sends you, and talk live with push-to-talk.
>
> Requires a Dot Dash device.

**Keywords:**

> morse code,messenger,walkie talkie,voice notes,screen-free,kids messenger,push to talk,pager

(Unlisted apps do not show in search, so keywords hardly matter — but the field
is required. Swap "kids messenger" out if it sits wrong with the copy rules.)

| Field | Value |
|---|---|
| Support URL | `https://dotdashdevice.com/faq/` |
| Marketing URL | `https://dotdashdevice.com` |
| Version | 1.0 |
| Copyright | `2026 <your legal name or company>` |

## 5. Screenshots

The project is set to run on **iPhone and iPad**, so App Store Connect will ask
for both:

- **iPhone:** the 6.9" slot (1320×2868, or 1290×2796). Smaller sizes are scaled
  down from it.
- **iPad:** the 13" slot (2064×2752).

Take them **signed in to the demo account** so no real data shows. Easiest: the
iOS Simulator (iPhone 16/17 Pro Max, and iPad Pro 13"), ⌘S saves a full-size
screenshot. 3–5 each is plenty: Chat mid-conversation, Log, Settings → friends,
the pre-written messages list, and a chat with the voice note / walkie buttons.

If you would rather not do iPad screenshots: the app can be made iPhone-only,
but that needs a new build (23), and it has to happen **before** the first
release — Apple does not let a released app drop iPad.

## 6. Build

Build → **+** → pick **22** (or 23). Export compliance is already answered by the
Info.plist flag, so it should not ask.

## 7. Sign-in and contact

App Review Information:

- Sign-in required: **Yes**
- User name: `appreview@dotdashdevice.com`
- Password: the current demo password (step 0)
- Contact: your name, phone and email (Apple only)

## 8. Review notes  (paste all of this)

> This app is intended for UNLISTED distribution. It is the companion app for the Dot Dash, a physical messenger we sell directly at dotdashdevice.com; it is useless without the device, so we would like it reachable only by the link we give our customers. We are submitting an unlisted distribution request alongside this build.
>
> Dot Dash is a companion to a physical messenger device, so full use normally needs the hardware. The demo account above is already paired to a virtual Dot Dash that we run. It stays online and replies when you send it a message from the Chat tab.
>
> Main features: Chat sends messages and shows replies. Log shows recent activity and any new contact requests waiting for approval. Settings covers the device's friends, its pre-written messages, Wi-Fi networks, notifications and account deletion. Tutorials explains the device itself. Notifications are off until turned on in Settings.
>
> Native features: push notifications for new messages and requests; the microphone for voice notes and walkie calls (below); setting up a device's Wi-Fi directly from the iPhone over the device's own network; and universal links, so a chat link opens straight into the app.
>
> Messaging safeguards (guideline 1.2): a Dot Dash can only exchange messages with contacts the account holder has approved in this app. New contact requests wait for that approval. Removing a contact blocks them immediately. The pre-written messages a device can send are a list the account holder controls. Support contact: support@dotdashdevice.com, published in the privacy policy.
>
> Microphone: the walkie model of Dot Dash has a microphone and speaker. In a chat with one, two buttons appear below the message box: Voice note and Walkie. The app uses the microphone only while you hold the record button (a voice note of up to 10 seconds) or the talk button during a push-to-talk call, and it asks permission the first time. The demo device is set up as a walkie, so you can record and send a voice note from Chat and it will reply that it arrived. A live call needs the physical device to answer, so a call will not connect on the demo account. The attached video shows a call with real hardware. Voice notes are kept on our server for 7 days so they can be played. Calls are relayed live and never recorded.

Attach the call video under **Attachment**.

## 9. Release option, then submit

- Version Release: **Manually release this version.** This is the safety catch:
  if Apple approves the app before the unlisted request, it waits instead of
  going live publicly.
- **Add for Review → Submit.**

## 10. Request unlisted distribution

Straight after submitting: Apple's **Unlisted app distribution** page
(developer.apple.com/support/unlisted-app-distribution) links the request form.
It asks for the app name, the Apple ID (App Information → Apple ID, a number),
and why. Suggested answers:

- **Who it is for:** customers who have bought a Dot Dash device from
  dotdashdevice.com.
- **Why unlisted:** the app does nothing without the device, which is sold only
  through our own site, so it should be reachable only through the link we give
  buyers rather than found by people who cannot use it.

Apple says it answers within about three business days; developer forum reports
say it can take longer. Apple can also say no — unlisted is meant for limited
audiences, and a consumer product sold openly is a judgement call on their side.
If they decline, the fallback is an ordinary public listing, released by you.

## 11. Approved — release it

Once **both** are approved, Pricing and Availability shows the distribution
method as **Unlisted** and gives the app's link. Then **Release This Version**.
Every later version stays unlisted automatically.

If the app is approved but the unlisted answer has not come: leave it
unreleased and wait. Do not release it as public by accident.

## 12. After release — tell Claude the link

Send Claude the App Store link. It goes into `APP_STORE_URL` in two files
(`app/src/main.jsx`, `site/c/index.html`); the badge then comes back and links
straight to the listing, and the TestFlight steps are skipped. That is two web
deploys (the app and the chat page), done when you say.

Until then, those two files already show a plain **"Get the iOS app"** button
instead of Apple's badge (committed, **not deployed**). Deploy them **before
step 9** if you want the live pages clean while the reviewer looks — Claude can
do that on your word.

Keep TestFlight going for beta builds; it runs alongside the store version.
Keep `dotdash-demo` running through review and after.
