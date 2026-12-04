# Review demo account

Apple's reviewers have no Dot Dash hardware. Without this, the app opens onto a
sign-in wall and, behind it, a pairing flow for a device they do not have —
which is the standard rejection for a hardware companion app.

Two pieces:

- **`provision-demo.mjs`** writes everything the pairing flow would have written:
  an Auth user, `profile/parent`, one device, the two public identity records,
  and a little chat history. Idempotent; it resets the password each run.
- **`demo-device.mjs`** is a virtual device. It holds presence open so the child
  shows as online and replies when the reviewer sends a message. It never sends
  unprompted — the seeded history covers what a conversation looks like. It speaks the same MQTT the firmware
  does, on the same shared device credential, so the broker needs no changes.

## Deployed

    /root/dotdash_demo/{demo-device.mjs, demo.env, node_modules}
    /etc/systemd/system/dotdash-demo.service

    systemctl status dotdash-demo
    journalctl -u dotdash-demo -f

`demo.env` holds the device MQTT password (0600). Keep this service running
through any review round, and leave it running afterwards — a reviewer can come
back to a build weeks later.

## Re-provisioning

`provision-demo.mjs` needs `firebase-admin`, which lives in the bridge's
`node_modules`, so run it from there:

    scp demo/provision-demo.mjs root@45.55.47.32:/root/dotdash_bridge/
    ssh root@45.55.47.32 'cd /root/dotdash_bridge && node provision-demo.mjs'
    ssh root@45.55.47.32 'rm /root/dotdash_bridge/provision-demo.mjs'

It prints a fresh password. Put it in App Store Connect before anything else —
the old one stops working the moment this runs.

Note it creates the Auth user over the Identity Toolkit REST API rather than
`firebase-admin/auth`: that module pulls in `jwks-rsa` -> `jose`, which is ESM
and cannot be `require()`d on the droplet's Node 18.

## Walkie mode (for the microphone review)

`DEMO_WALKIE=1` in `demo.env` makes the device publish the walkie marker, so
the app shows the Voice note | Walkie buttons for the demo account. Off by
default. Turn it on only when the build in review carries the microphone
permission; see `docs/app-store-review.md` section 6.

## The demo identity

    parent    DEMO0101
    child     ROBIN0614
    device    A0:B1:C2:D3:E4:F5
    email     appreview@dotdashdevice.com

Deliberately not a real family. This identity is public in the `identities`
collection and anyone can send a friend request to it.

## App Store Connect copy (in use during TestFlight)

**Beta App Description**

> Dot Dash is a companion app for the Dot Dash messenger, a small screen-free
> device that lets children send and receive messages in Morse code. Parents use
> this app to set a device up, choose who it can talk to, approve the phrases it
> can send, and exchange messages with their child.

**App Review / Beta App Review notes**

> Dot Dash is a companion to a physical Morse-code messenger for children, so
> full functionality normally requires the hardware.
>
> The demo account below is already paired to a device so the app can be
> reviewed end to end. The paired child is a demo device we run, not a physical
> one, and it is online continuously — it will reply if you send it a message
> from the Chat tab.
>
> To see the main features: Chat sends a message to the child and shows their
> replies. Monitor shows the child's recent activity and any requests needing a
> parent's approval. Settings covers the child's approved contacts, their
> allowed phrases, the device's Wi-Fi networks, notifications, and account
> deletion.
>
> Notifications are off until enabled in Settings.
>
> Microphone: some Dot Dash models have a microphone and speaker. For those, the
> Chat tab shows two buttons below the message box, Voice note and Walkie. The
> app uses the microphone only while you hold the record button (a voice note of
> up to 10 seconds) or the talk button during a push-to-talk call with the
> device, and it asks permission the first time. The demo device is set up as
> one of these models, so you can record and send a voice note from Chat and it
> will confirm that it arrived. A live call needs the physical device to answer,
> so on the demo account a call will not connect; the attached video
> shows a call with real hardware.

**Sign-in required:** yes. Credentials from `provision-demo.mjs`.

**Privacy policy:** https://app.dotdashdevice.com/privacy.html
(source at `app/public/privacy.html`)

## Full App Store launch copy (NOT used during TestFlight)

**Superseded 2026-12-04 by `docs/app-store-launch.md`**, which holds the final
launch copy (revised promotional text and review notes for an unlisted launch)
and the step-by-step order. The text below is kept for history only.

Written 2026-11-20 for the public App Store listing. **Sam's call: during the
TestFlight stage this is left out** and the copy above stays in use. Paste
these in only when the app goes to the full App Store. It follows the copy
rules: "message", never "text", and no "parent", "family" or "child".

Before launch, also fix the App Store badge on the public pages (see the
App Store notes in `docs/app-store-review.md`).

**Subtitle** (30 max)

> Morse code messenger companion

**Promotional text** (170 max)

> New: voice notes and walkie calls. With a walkie Dot Dash, send a 10-second voice note or talk live with push-to-talk, right from Chat.

**Description**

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

**Keywords** (100 max)

> morse code,messenger,walkie talkie,voice notes,screen-free,kids messenger,push to talk,pager

**Beta / listing description** (replaces the Beta App Description above)

> Dot Dash is the companion app for the Dot Dash, a small screen-free messenger that sends Morse code and pre-written messages over Wi-Fi. Use the app to set up a Dot Dash, choose its friends and the messages it can send, and chat with it from your phone. With a walkie Dot Dash you can also send voice notes and talk live with push-to-talk.

**What's New / What to Test** (the build that first carries audio)

> New in this build: voice notes and walkie calls.
> • Voice notes: in a chat with a walkie Dot Dash, tap Voice note, hold the button to record up to 10 seconds, then play it back and tap Send. Voice notes from a walkie play right in the chat and in the Log.
> • Walkie calls: when the walkie is online, tap Walkie, then Call. Hold the big button to talk and let go to listen.
> • The app asks to use your microphone only the first time you record or call. A Dot Dash without a walkie never shows these buttons.
> Also new: a Dot Dash loading screen and refreshed Settings icons.

**App Review notes** (replaces the review notes above)

> Dot Dash is a companion to a physical messenger device, so full use normally needs the hardware. The demo account below is already paired to a virtual Dot Dash that we run. It stays online and replies when you send it a message from the Chat tab.
>
> Main features: Chat sends messages and shows replies. Log shows recent activity and any new contact requests waiting for approval. Settings covers the device's friends, its pre-written messages, Wi-Fi networks, notifications and account deletion. Tutorials explains the device itself. Notifications are off until turned on in Settings.
>
> Microphone: the walkie model of Dot Dash has a microphone and speaker. In a chat with one, two buttons appear below the message box: Voice note and Walkie. The app uses the microphone only while you hold the record button (a voice note of up to 10 seconds) or the talk button during a push-to-talk call, and it asks permission the first time. The demo device is set up as a walkie, so you can record and send a voice note from Chat and it will reply that it arrived. A live call needs the physical device to answer, so a call will not connect on the demo account. The attached video shows a call with real hardware. Voice notes are kept on our server for 7 days so they can be played. Calls are relayed live and never recorded.
