    import React, { useState, useEffect, useRef } from 'react';
    import mqtt from 'mqtt';
    import { sha256 } from 'js-sha256';
    import './index.css';
    import { createRoot } from 'react-dom/client';
    import { initializeApp } from 'firebase/app';
    import { getAuth, initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, signInWithEmailAndPassword, createUserWithEmailAndPassword, onAuthStateChanged, signOut, sendPasswordResetEmail, signInAnonymously, signInWithCustomToken, deleteUser, reauthenticateWithCredential, EmailAuthProvider } from 'firebase/auth';
    import { getFirestore, collection, doc, setDoc, getDoc, getDocs, onSnapshot, deleteDoc, updateDoc, query, orderBy, limit, writeBatch } from 'firebase/firestore';
    import { getMessaging, getToken, deleteToken, isSupported as messagingSupported } from 'firebase/messaging';
    import { registerPlugin, CapacitorHttp } from '@capacitor/core';
    import { Share as NativeShare } from '@capacitor/share';
    import ContactApp, { savedContactChats } from './ContactApp.jsx';
// The mark as line art. It replaces three <img src="raw.githubusercontent.com/
// .../icon.jpg"> on the entry screens: the only thing in the bundle that
// fetched a brand asset over the network at runtime, so the first screen of a
// device with no connection yet -- which is every Dot Dash before setup -- had
// a broken image where the logo goes. icon.jpg is untouched and is still the
// favicon, the manifest icon and the Home Screen icon.
import Mark from './Mark.jsx';
import { walkieCall } from './walkieCall.js';
import { isVoicePayload, int16LEToFloat, makeHighPass, highPassProcess, LinearResampler, floatToInt16LE, WIRE_RATE } from './walkieAudio.js';
import voiceWorkletSource from './voiceWorklet.js?raw';

    // =========================================================================
    // ✅ YOUR FIREBASE CONFIGURATION ✅
    // =========================================================================
    let firebaseConfig = {
      apiKey: "AIzaSyBbVZw3R8YbWgAPaj3LCqM4qajdTRdN3LU",
      authDomain: "dotdash-6833f.firebaseapp.com",
      projectId: "dotdash-6833f",
      storageBucket: "dotdash-6833f.firebasestorage.app",
      messagingSenderId: "1059232518724",
      appId: "1:1059232518724:web:64129bc5d02521d64c2211"
    };
    
    const isCanvas = typeof __firebase_config !== 'undefined';
    if (isCanvas) { firebaseConfig = JSON.parse(__firebase_config); }
    // =========================================================================

    // True inside the Capacitor iOS app, false in any browser. Declared here
    // rather than beside notify() below because auth creation depends on it.
    const isNativeApp = () => {
      const cap = window.Capacitor;
      return !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
    };

    // Android one-tap install (2026-12-04). Chrome, Samsung Internet and Edge
    // fire beforeinstallprompt once the page qualifies as installable (manifest
    // with name, icons and start_url). Caught here at load, before React
    // mounts, because the event can fire before any component exists; held so
    // the landing page's button can show the browser's own install sheet.
    // iOS never fires it -- that is what the TestFlight steps are for.
    let installPromptEvent = null;
    const INSTALL_CHANGED = 'dotdash-install-changed';
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();               // no mini-infobar: the page offers it
      installPromptEvent = e;
      window.dispatchEvent(new Event(INSTALL_CHANGED));
    });
    window.addEventListener('appinstalled', () => {
      installPromptEvent = null;
      window.dispatchEvent(new Event(INSTALL_CHANGED));
    });
    const isAndroid = () => /Android/i.test(navigator.userAgent);
    // iPadOS reports itself as a Mac; the touch points give it away.
    const isIOSWeb = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    // Already opened from the Home Screen: offering to install is noise.
    const isInstalledWebApp = () =>
      window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;

    // Remembered web choice (2026-12-04). Someone who picks "Someone invited me
    // to chat" in the Home Screen web app lands on the chat page; without this,
    // every later open started at the chooser again. The choice is remembered
    // here and an installed web app goes straight back to the chat. "I have a
    // Dot Dash" forgets it, and so does ?welcome (the chat page's way back), so
    // nobody is shut out of the account side. Web only: the iOS app has its own
    // contact mode. A plain browser tab is left alone.
    const WEB_ENTRY_KEY = 'dotdash-web-entry';
    const CHAT_PAGE_URL = 'https://dotdashdevice.com/c/';
    const rememberWebEntry = (v) => { try { v ? localStorage.setItem(WEB_ENTRY_KEY, v) : localStorage.removeItem(WEB_ENTRY_KEY); } catch {} };
    (() => {
      if (isNativeApp()) return;
      if (new URLSearchParams(location.search).has('welcome')) { rememberWebEntry(null); return; }
      let v = null; try { v = localStorage.getItem(WEB_ENTRY_KEY); } catch {}
      if (v === 'chat' && isInstalledWebApp()) location.replace(CHAT_PAGE_URL);
    })();

    const app = initializeApp(firebaseConfig);

    // Firebase Auth's default storage NEVER SETTLES under capacitor://localhost:
    // onAuthStateChanged simply never fires, and no error callback runs either,
    // so the app sits on its loading spinner forever with nothing in the console
    // to explain it. Verified on the simulator -- getAuth() never fired, and
    // indexedDB persistence fired immediately.
    //
    // The browser deliberately keeps getAuth(). Its default is localStorage, and
    // moving the web app to indexedDB would relocate where sessions live and
    // sign every existing user out once, to fix a problem browsers do not have.
    const auth = isNativeApp()
      ? initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] })
      : getAuth(app);

    const db = getFirestore(app);
    const appId = typeof __app_id !== 'undefined' ? __app_id : 'dotdash';

    // ---------- NOTIFICATIONS ----------
    // One entry point, because the same three events have to reach a parent
    // through whichever shell they happen to be running in.
    //
    //   iOS app (Capacitor) -> a NATIVE local notification, and only while the
    //       app is in the foreground. Backgrounded alerts are the push bridge's
    //       job: iOS suspends this app, so its MQTT connection is gone and it
    //       cannot know anything happened. The bridge stays subscribed around
    //       the clock and goes out through APNs instead.
    //       These cannot double up -- iOS suppresses remote banners while an app
    //       is active, which is exactly the window this branch covers.
    //
    //   Web with the Notification API -> what the app has always done.
    //
    //   Anything else -> nothing, silently. WKWebView has no window.Notification
    //       at all, and neither does iOS Safari in a plain tab, so this has to
    //       fail quietly rather than throw inside the MQTT handler.
    const notify = (title, body) => {
      try {
        if (isNativeApp()) {
          const ln = window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications;
          // id must fit a 32-bit int; the clock is unique enough for a banner.
          if (ln) ln.schedule({ notifications: [{ title, body, id: Date.now() % 2147483647 }] });
          return;
        }
        if ('Notification' in window && Notification.permission === 'granted') {
          new Notification(title, { body });
        }
      } catch (e) {}
    };

    // ---------- WEB PUSH REGISTRATION ----------
    // Public VAPID key. Safe in client code by design -- it is the public half
    // of the pair, and the private half never leaves Firebase.
    // Strip the 4-digit PIN off a NAME+PIN id for display, so a parent sees the
    // same name their child sees on the device -- the firmware does the same
    // thing to a sender before showing it.
    //
    // DISPLAY ONLY. Matching, filtering and every topic hash keep the full id;
    // two children can share a first name and only the PIN tells them apart.
    // Settings still shows the full id for when a parent needs to look one up.
    const displayName = (id) => {
      if (typeof id !== 'string') return id;
      const short = id.replace(/\d{4}$/, '');
      return short || id;
    };

    // ---------- WI-FI LIST SYNC ----------
    // Must mirror wifiKeystreamXor() in Network.ino byte for byte; a mismatch
    // would write garbage credentials to a device rather than fail loudly.
    //
    // OBFUSCATION, not encryption, and the difference is worth stating: every
    // device shares one MQTT credential with readwrite on doorbell/cmd/+, so a
    // leaked credential can read any device's command topic. Keying on that
    // device's own name+PIN means a reader needs that too. It does NOT survive
    // brute-forcing name+PIN from the topic hash -- per-device broker
    // credentials are the real fix.
    const WIFI_US = String.fromCharCode(0x1f);   // field separator; '|' is legal in a password

    const wifiObfuscate = (plain, myID) => {
      const bytes = new TextEncoder().encode(plain);
      let out = '', block = -1, key = null;
      for (let i = 0; i < bytes.length; i++) {
        const b = Math.floor(i / 32);
        // LOWERCASED, because the firmware's sha256() helper lowercases and
        // trims whatever it is handed -- including this key -- and a device
        // named INSTA0515 therefore keys on "insta0515|wifi|0". Hashing the id
        // as stored produced a different keystream on every sync: the device
        // decoded the payload into binary, stored that as an SSID, and then
        // reported the garbage back. Nothing failed loudly at any point.
        if (b !== block) { key = sha256.array(`${myID}|wifi|${b}`.toLowerCase().trim()); block = b; }
        out += (bytes[i] ^ key[i % 32]).toString(16).padStart(2, '0');
      }
      return out;
    };

    // How many recent messages the app pulls from Firestore. Local history in
    // localStorage is not capped by this -- older messages a device has already
    // seen stay visible; this only bounds what is re-read from the server.
    const MESSAGE_PAGE = 100;

    // Beta only: the "Beta firmware" row in Settings, which asks a device to install
    // its latest -t test build (firmware CMD,BETA_UPDATE). Set to false -- and
    // remove the firmware side -- when the product leaves beta.
    const SHOW_BETA_FIRMWARE = true;

    // Phone contacts (the SMS bridge) are built but not finished, and they are a
    // candidate for a paid tier, so they stay out of what anyone else sees. Off
    // means the app never calls /sms/contacts at all -- not a hidden button with
    // live traffic behind it. Vite folds this constant, so the form and its copy
    // leave the bundle rather than merely going unrendered.
    //
    // ON for one target only: `npm run deploy:test`, which sets the variable and
    // puts the feature on test.html, where the work continues. The plain `build`
    // leaves it OFF, and that is what BOTH the iOS app (ios:sync) and production
    // (deploy:prod) are built from -- so shipping it takes a deliberate act, not
    // just a forgotten line.
    //
    // A flag rather than a branch on purpose. The code around this moves every
    // week (the comma fix, the wake recap, the taxonomy rename all landed after
    // the bridge did), and a long-lived app branch would either rot or have to be
    // merged constantly. It also becomes the paywall hook rather than being
    // replaced by one: when there is an entitlement to check, this stops being a
    // constant and becomes that check, in the one place everything already reads.
    const SHOW_PHONE_CONTACTS = import.meta.env.VITE_PHONE_CONTACTS === '1';
    // Contacts reached by a private link to a chat page instead of SMS
    // (dotdashdevice.com/c/...). No carrier approval involved, so this can reach
    // the pilot while SMS waits on Twilio. Same bridge, same contact IDs.
    const SHOW_LINK_CONTACTS = import.meta.env.VITE_LINK_CONTACTS === '1';
    const SHOW_BRIDGE_CONTACTS = SHOW_PHONE_CONTACTS || SHOW_LINK_CONTACTS;

    // The iOS app is a TestFlight beta, not an App Store listing, so the badge on
    // the landing page leads to instructions rather than straight to a store page:
    // a link to a beta is useless to anyone who has not installed TestFlight first.
    // Replace both of these with the App Store listing once the app ships.
    const TESTFLIGHT_JOIN_URL = 'https://testflight.apple.com/join/NxFDSV39';
    const TESTFLIGHT_APP_NAME = 'TestFlight';
    // The App Store listing: public, released 2026-12-05. If it is ever
    // emptied, "Get the iOS app" is a plain button that leads to the TestFlight
    // steps: Apple reserves its "Download on the App Store" badge for apps that
    // are actually listed. Set it and the badge returns, linking straight out.
    const APP_STORE_URL = 'https://apps.apple.com/us/app/dot-dash-parent/id6811446726';

    const PUSH_ID_KEY = 'dotdash_push_token_id';
    const PUSH_MINT_KEY = 'dotdash_push_minted';
    // The account this install's token is registered under, and the accounts whose
    // owner switched notifications OFF here -- the one thing that must survive a
    // relaunch, or the app would helpfully turn them back on every time.
    const PUSH_UID_KEY = 'dotdash_push_uid';
    const pushOffKey = (uid) => `dotdash_push_off_${uid}`;
    const VAPID_PUBLIC_KEY =
      'BFuCduXya7RRSfwlQoZWbKoOcJhkWtzr6mz9OsHJNGWUNA7j4LJB21kpVP__Vo8BayRxwh7MKy_IeGLorIvK2jU';

    // Turns on background notifications and hands the resulting token to the
    // push bridge by writing it where the bridge looks.
    //
    // MUST be called from a tap. iOS only grants notification permission from
    // inside a user-gesture handler -- asking on page load fails silently, with
    // no prompt and no error, which is exactly how this looks broken.
    //
    // On iOS it also requires the app to have been added to the Home Screen.
    // Safari in a plain tab has no Push API at all, so this reports that rather
    // than leaving someone tapping a button that cannot work.
    // Running from the Home Screen as an installed web app, rather than in a
    // browser tab.
    const isStandalone = () =>
      window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

    async function enableWebPush(uid) {
      if (!uid) return { ok: false, reason: 'Sign in first.' };

      const standalone = isStandalone();
      const iOS = /iPad|iPhone|iPod/.test(navigator.userAgent);

      // NATIVE. Uses the Firebase messaging plugin rather than Capacitor's own
      // push plugin, because that one yields a raw APNs device token and FCM's
      // send API takes an FCM registration token -- the bridge would have had to
      // speak APNs directly, certificates and all. This way the token drops into
      // the same pushTokens collection the bridge already reads, and the bridge
      // needs no changes whatsoever.
      //
      // Imported dynamically so the browser build never pulls the native path in.
      if (isNativeApp()) {
        try {
          const { FirebaseMessaging } = await import('@capacitor-firebase/messaging');
          const perm = await FirebaseMessaging.requestPermissions();
          if (perm.receive !== 'granted') {
            return { ok: false, reason: 'Notifications are blocked. You can turn them back on in iOS Settings.' };
          }
          // Foreground banners come from LocalNotifications rather than APNs.
          // It is the same iOS authorization, so this never shows a second
          // prompt -- it just makes sure the plugin has asked before notify()
          // needs it. This used to happen on launch; it belongs here.
          try {
            const ln = window.Capacitor?.Plugins?.LocalNotifications;
            if (ln) await ln.requestPermissions();
          } catch (e) {}
          return await registerNativeToken(uid);
        } catch (e) {
          return { ok: false, reason: `Could not turn on notifications: ${e.message}` };
        }
      }
      return await enableBrowserPush(uid, { iOS, standalone });
    }

    // Mints a token and writes it where the bridge looks. Split out of
    // enableWebPush so the launch reconciliation below can reuse it without
    // re-requesting permission.
    async function registerNativeToken(uid) {
      const { FirebaseMessaging } = await import('@capacitor-firebase/messaging');
      // A fresh INSTALL that gets handed back its predecessor's token is the
      // TestFlight trap: the app container (and with it localStorage) is
      // wiped on delete, but Firebase's installation id lives in the
      // keychain and survives. So the new install re-registers the token
      // the OLD install minted -- and FCM keeps that token pointed at the
      // old install's APNs token, in the old install's APNs environment.
      // Xcode builds are sandbox, TestFlight builds are production, so the
      // carried-over mapping sends every notification into the void while
      // FCM cheerfully reports ok=1 failed=0.
      //
      // No stored id means this install has never registered, so throw the
      // inherited token away and mint one that belongs to THIS install.
      //
      // The mint marker covers the case a fresh install does not: updating
      // through TestFlight KEEPS the container, so an app carrying a token
      // inherited before this code existed would look like a returning
      // install and keep it forever. Builds before the marker never wrote
      // one, so its absence re-mints exactly once, then never again.
      let needsFresh = false;
      try {
        needsFresh = !localStorage.getItem(PUSH_ID_KEY) || !localStorage.getItem(PUSH_MINT_KEY);
      } catch (e) { needsFresh = true; }
      if (needsFresh) {
        try { await FirebaseMessaging.deleteToken(); } catch (e) {}
      }

      const { token } = await FirebaseMessaging.getToken();
      if (!token) return { ok: false, reason: 'Could not get a notification token.' };

      const id = sha256(token).slice(0, 32);
      const ua = navigator.userAgent.slice(0, 200);
      await setDoc(doc(db, 'artifacts', appId, 'users', uid, 'pushTokens', id), {
        token, platform: 'ios-app', userAgent: ua, updatedAt: Date.now(),
      });
      try {
        const existing = await getDocs(collection(db, 'artifacts', appId, 'users', uid, 'pushTokens'));
        await Promise.all(existing.docs
          .filter((d) => d.id !== id && d.data().userAgent === ua)
          .map((d) => deleteDoc(d.ref)));
      } catch (e) {}
      try {
        localStorage.setItem(PUSH_ID_KEY, id);
        localStorage.setItem(PUSH_MINT_KEY, '1');
        localStorage.setItem(PUSH_UID_KEY, uid);
      } catch (e) {}
      return { ok: true, reason: 'Notifications are on for this device.' };
    }

    // Notifications are ON by default in the app -- a parent who paired a device
    // to be told when their child writes should not have to find a toggle first.
    // So after signing in the app asks iOS once, and registers this account's
    // token itself.
    //
    // Two things this has to get right:
    //
    // - A TOKEN BELONGS TO AN ACCOUNT. iOS grants permission to the app, but the
    //   token is written under one account. Signing in as someone else on the
    //   same phone left the new account with permission granted and no token --
    //   the toggle read off, and turning it on by hand was the only way. Here a
    //   new account registers straight away, with no second iOS dialog.
    // - OFF MEANS OFF. Turning the toggle off leaves iOS permission granted, so
    //   without pushOffKey the next launch would turn it back on.
    //
    // Only the WEB needs a tap handler to ask; the native app may ask whenever it
    // likes, and iOS shows that dialog once per install -- after a refusal
    // requestPermissions returns denied without showing anything.
    async function ensureNativePush(uid) {
      if (!uid || !isNativeApp()) return false;
      try { if (localStorage.getItem(pushOffKey(uid))) return false; } catch (e) {}
      try {
        const { FirebaseMessaging } = await import('@capacitor-firebase/messaging');
        let perm = await FirebaseMessaging.checkPermissions();
        if (perm.receive !== 'granted' && perm.receive !== 'denied') {
          perm = await FirebaseMessaging.requestPermissions();
          // Foreground banners come from LocalNotifications, the same iOS
          // authorization -- asking now means notify() never has to.
          if (perm.receive === 'granted') {
            try {
              const ln = window.Capacitor?.Plugins?.LocalNotifications;
              if (ln) await ln.requestPermissions();
            } catch (e) {}
          }
        }
        if (perm.receive !== 'granted') return false;
        // Already registered for THIS account on this install: nothing to write.
        try {
          if (localStorage.getItem(PUSH_UID_KEY) === uid
            && localStorage.getItem(PUSH_MINT_KEY)
            && localStorage.getItem(PUSH_ID_KEY)) return true;
        } catch (e) {}
        const r = await registerNativeToken(uid);
        return !!r.ok;
      } catch (e) { return false; }
    }

    async function enableBrowserPush(uid, { iOS, standalone }) {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        return {
          ok: false,
          reason: iOS && !standalone
            ? 'On iPhone, notifications only work once this page is added to your Home Screen. Tap Share, then "Add to Home Screen", and open it from there.'
            : 'This browser does not support push notifications.',
        };
      }
      if (!(await messagingSupported())) {
        return { ok: false, reason: 'Push messaging is not available in this browser.' };
      }

      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        return { ok: false, reason: 'Notifications are blocked. You can turn them back on in Settings.' };
      }

      const reg = await navigator.serviceWorker.register('/firebase-messaging-sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;

      const token = await getToken(getMessaging(app), {
        vapidKey: VAPID_PUBLIC_KEY,
        serviceWorkerRegistration: reg,
      });
      if (!token) return { ok: false, reason: 'Could not get a notification token.' };

      // A push token is far longer than the 1500-byte cap on a Firestore
      // document id, so the id is a digest and the token lives in a field.
      const id = sha256(token).slice(0, 32);
      const ua = navigator.userAgent.slice(0, 200);
      await setDoc(doc(db, 'artifacts', appId, 'users', uid, 'pushTokens', id), {
        token,
        platform: isNativeApp() ? 'ios-app' : (iOS ? 'ios-web' : 'web'),
        userAgent: ua,
        updatedAt: Date.now(),
      });

      // Drop this device's PREVIOUS tokens. Deleting a Home Screen app throws
      // away its push subscription but leaves the token in Firestore, and FCM
      // keeps reporting those as delivered -- so they pile up and silently
      // absorb notifications that never arrive anywhere. Matched on user agent,
      // which is the same phone re-registering.
      try {
        const existing = await getDocs(collection(db, 'artifacts', appId, 'users', uid, 'pushTokens'));
        await Promise.all(existing.docs
          .filter((d) => d.id !== id && d.data().userAgent === ua)
          .map((d) => deleteDoc(d.ref)));
      } catch (e) {}

      try { localStorage.setItem(PUSH_ID_KEY, id); } catch (e) {}
      return { ok: true, reason: 'Notifications are on for this device.' };
    }

    // Turning them OFF deletes the token the bridge sends to. Browser permission
    // itself cannot be revoked from script -- only the user can, in Settings --
    // so removing the token is what actually stops the notifications, and it
    // stops them for THIS device without touching the parent's other phones.
    async function disableWebPush(uid) {
      let id = null;
      try { id = localStorage.getItem(PUSH_ID_KEY); } catch (e) {}

      if (uid && id) {
        try { await deleteDoc(doc(db, 'artifacts', appId, 'users', uid, 'pushTokens', id)); } catch (e) {}
      }
      // Delete the token itself, so turning the toggle back on mints a new one.
      // This has to go through the native plugin on iOS: the web SDK's
      // deleteToken works on a messaging instance WKWebView cannot even create,
      // so it threw, got swallowed, and the token survived every toggle.
      if (isNativeApp()) {
        try {
          const { FirebaseMessaging } = await import('@capacitor-firebase/messaging');
          await FirebaseMessaging.deleteToken();
        } catch (e) {}
      } else {
        try { await deleteToken(getMessaging(app)); } catch (e) {}
      }
      try { localStorage.removeItem(PUSH_ID_KEY); } catch (e) {}
      return { ok: true, reason: 'Notifications are off for this device.' };
    }

    // Is this browser currently registered? Checked against Firestore rather
    // than trusting localStorage alone: a token pruned as dead at the other end
    // would otherwise still show as on.
    async function webPushState(uid) {
      if (!uid) return false;

      // NATIVE asks the plugin, not window.Notification -- that API does not
      // exist in a WKWebView, so testing it here reported "off" on iOS even
      // when notifications were working. The toggle read as off forever.
      if (isNativeApp()) {
        try {
          const { FirebaseMessaging } = await import('@capacitor-firebase/messaging');
          const perm = await FirebaseMessaging.checkPermissions();
          if (perm.receive !== 'granted') return false;
        } catch (e) {
          return false;
        }
        let nid = null;
        try { nid = localStorage.getItem(PUSH_ID_KEY); } catch (e) {}
        if (!nid) return false;
        try {
          const snap = await getDoc(doc(db, 'artifacts', appId, 'users', uid, 'pushTokens', nid));
          return snap.exists();
        } catch (e) {
          return false;
        }
      }

      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
      let id = null;
      try { id = localStorage.getItem(PUSH_ID_KEY); } catch (e) {}
      if (!id) return false;
      try {
        const snap = await getDoc(doc(db, 'artifacts', appId, 'users', uid, 'pushTokens', id));
        return snap.exists();
      } catch (e) {
        return false;
      }
    }

    // --- Inline SVG Icons ---
    const Shield = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>;
    // Deliberately mirrors the device's own gauge: same body-and-nub outline, one
    // bar left. A parent glancing at the app sees the shape their child is
    // looking at on the hardware.
    const Bell = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>;
    const UserPlus = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" y1="8" x2="19" y2="14"/><line x1="22" y1="11" x2="16" y2="11"/></svg>;
    const BatteryLow = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><rect x="2" y="7" width="16" height="10" rx="2"/><line x1="22" y1="11" x2="22" y2="13"/><rect x="4" y="9" width="3" height="6" fill="currentColor" stroke="none"/></svg>;
    const LogOut = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>;
    const Plus = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>;
    const SettingsIcon = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>;
    const MessageCircle = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="m3 21 1.9-5.7a8.5 8.5 0 1 1 3.8 3.8z"/></svg>;
    const BookOpen = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>;
    const Volume2 = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>;
    const Send = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>;
    const AlertTriangle = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>;
    const ChevronRight = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><polyline points="9 18 15 12 9 6"/></svg>;
    const Eye = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>;
    const EyeOff = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>;
    const Star = ({className}) => <svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>;
    const GripVertical = ({className}) => <svg viewBox="0 0 24 24" fill="currentColor" className={className}><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>;
    const Trash2 = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>;
    const Mic = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><line x1="12" y1="18" x2="12" y2="22"/></svg>;
    // A handset with an aerial: the walkie, not a phone.
    const WalkieIcon = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true"><line x1="9" y1="2" x2="9" y2="7"/><rect x="6" y="7" width="12" height="15" rx="2"/><line x1="10" y1="11" x2="14" y2="11"/><circle cx="12" cy="16.5" r="2"/></svg>;
    const Users = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>;
    const Phone = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/></svg>;
    const LinkIcon = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>;
    const ArrowRight = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>;
    const ArrowLeft = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>;
    const Cpu = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><rect x="4" y="4" width="16" height="16" rx="2" ry="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="4"/><line x1="15" y1="1" x2="15" y2="4"/><line x1="9" y1="20" x2="9" y2="23"/><line x1="15" y1="20" x2="15" y2="23"/><line x1="20" y1="9" x2="23" y2="9"/><line x1="20" y1="14" x2="23" y2="14"/><line x1="1" y1="9" x2="4" y2="9"/><line x1="1" y1="14" x2="4" y2="14"/></svg>;
    const Wifi = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>;
    const CheckCircle2 = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>;
    const Share = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>;
    const Info = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>;
    const Clock = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>;
    const X = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>;
    // "On an iPhone?" and the badge, plus the instructions it opens, in one
    // self-contained piece: it is offered both to an account holder on the
    // landing page and to a contact on the Connect waiting screen, and those
    // two live in different files with different navigation. Keeping the open
    // state inside means neither caller has to carry a route for it.
    //
    // Hidden inside the native app, where offering to install the app you are
    // already in reads as a bug.
    // On Android the iPhone offer is replaced by Add to Home Screen: one tap
    // where the browser supports the install prompt, otherwise the menu steps.
    const GetAndroidApp = ({ className = '' }) => {
      const [canPrompt, setCanPrompt] = useState(!!installPromptEvent);
      const [done, setDone] = useState(false);
      useEffect(() => {
        const sync = () => setCanPrompt(!!installPromptEvent);
        window.addEventListener(INSTALL_CHANGED, sync);
        return () => window.removeEventListener(INSTALL_CHANGED, sync);
      }, []);
      const install = async () => {
        const e = installPromptEvent;
        if (!e) return;
        installPromptEvent = null;        // a prompt can only be used once
        setCanPrompt(false);
        e.prompt();
        try {
          const { outcome } = await e.userChoice;
          if (outcome === 'accepted') setDone(true);
        } catch {}
      };
      return (
        <div className={`w-full max-w-sm ${className}`}>
          <p className="text-sm text-muted mb-3">On Android?</p>
          {done ? (
            <p className="text-ink font-bold">Added. Open Dot Dash from your Home Screen.</p>
          ) : canPrompt ? (
            <button onClick={install}
              className="w-full border-2 border-ink text-ink font-bold py-4 rounded-control active:opacity-70 transition-opacity">
              Add to Home Screen
            </button>
          ) : (
            <p className="text-ink">In your browser's menu, tap <span className="font-bold">Add to Home screen</span> or <span className="font-bold">Install app</span>.</p>
          )}
        </div>
      );
    };

    const GetIosApp = ({ className = '' }) => {
      const [open, setOpen] = useState(false);
      if (isNativeApp()) return null;
      // Android: the install offer, unless it is already open as an installed
      // app. iPhone behaviour is unchanged (a Home Screen web app still gets
      // the offer of the real app).
      if (isAndroid()) return isInstalledWebApp() ? null : <GetAndroidApp className={className} />;
      if (open) return (
        <div className="fixed inset-0 z-50 bg-ground overflow-y-auto">
          <div className="flex flex-col items-center min-h-full p-6 text-center">
            <button onClick={() => setOpen(false)} className="self-start p-2 -ml-2 mt-10 text-muted font-bold flex items-center active:text-ink">
              <ArrowLeft className="w-5 h-5 mr-1"/> Back
            </button>
            <Mark grid={24} px={48} className="text-ink mt-6" />
            <h1 className="font-device text-[22px] text-ink mt-6">Get the iOS app</h1>
            <p className="text-muted mt-2 max-w-sm">The Dot Dash app is in beta, so it is installed through Apple's {TESTFLIGHT_APP_NAME} app rather than the App Store.</p>

            <div className="w-full max-w-sm text-left space-y-5 mt-8">
              <div className="flex">
                <span className="shrink-0 w-8 h-8 rounded-full bg-accent text-accent-ink font-bold flex items-center justify-center mr-3">1</span>
                <p className="pt-1 text-ink">Download <span className="font-bold">“{TESTFLIGHT_APP_NAME}”</span> from the App Store.</p>
              </div>
              <div className="flex">
                <span className="shrink-0 w-8 h-8 rounded-full bg-accent text-accent-ink font-bold flex items-center justify-center mr-3">2</span>
                <p className="pt-1 text-ink">Afterwards, tap the link below to download the beta iOS app.</p>
              </div>
            </div>

            <a href={TESTFLIGHT_JOIN_URL} target="_blank" rel="noopener noreferrer"
              className="w-full max-w-sm bg-accent text-accent-ink font-bold py-5 rounded-control active:opacity-90 transition-colors mt-8">
              Download the beta iOS app
            </a>
            <p className="text-[13px] text-muted mt-4 mb-10 max-w-sm break-all">{TESTFLIGHT_JOIN_URL}</p>
          </div>
        </div>
      );
      if (APP_STORE_URL) return (
        <div className={`w-full max-w-sm ${className}`}>
          <p className="text-sm text-muted mb-3">On an iPhone?</p>
          {/* Same tab on iPhone/iPad: the App Store app takes over an
              apps.apple.com link only from the tab it was tapped in. Opened as
              a new tab, Chrome on iOS dropped it and reloaded this page. */}
          <a href={APP_STORE_URL} target={isIOSWeb() ? undefined : '_blank'} rel="noopener noreferrer" aria-label="Download on the App Store"
            className="inline-block rounded-control active:opacity-70 transition-opacity">
            <AppStoreBadge className="h-14 w-auto" />
          </a>
        </div>
      );
      return (
        <div className={`w-full max-w-sm ${className}`}>
          <p className="text-sm text-muted mb-3">On an iPhone?</p>
          <button onClick={() => setOpen(true)}
            className="w-full border-2 border-ink text-ink font-bold py-4 rounded-control active:opacity-70 transition-opacity">
            Get the iOS app
          </button>
        </div>
      );
    };

    // Apple's own "Download on the App Store" badge, supplied by Sam and
    // embedded rather than linked: the build is deliberately one self-contained
    // HTML file, and deploy:test/prod copy only that file, so a separate image
    // would simply never reach the server.
    const APP_STORE_BADGE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAUoAAABiCAYAAAA2oZrqAAAAAXNSR0IArs4c6QAAAERlWElmTU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAABSqADAAQAAAABAAAAYgAAAAAgLldsAAAnMUlEQVR4Ae2dC/xlUxXH94ypkKI8IhTRAw0KJUooQ0QhVKMRRV4p75jMRKExjFKo5BXThCKFNJUpRCVS9ELyJiTJs3D6fTf7zL777HPvufd/H+f+/3t9Pveec/Z7r3POOmuvtfZa40wJZFk2bs6cOes/++yzW6nIhuPHj19Wx6X0m1BSJSUnDCQMJAwMCwaeEo27b9y4cXfoN/fJJ5+8cOedd76hbPDjYhmzZ8/eSI3MEHFcJ5af0hIGEgYSBkYbBkTzLhFjeOhHPvKR34dzayCUcJFnn3329AUWWGA6BZ955hnzxz/+0Vx33XXm/vvvN//+97/D+uk6YSBhIGFg6DAgJtC89KUvNcsvv7xZe+21zcorr+zm8Izo4NTJkyfPcAkcc0L5uc99bvxrX/vac8WGbkvGNddcY7T0Nvfddx+XCRIGEgYSBkYtBl73utcZcZJmpZVWsnMUZ3nSjjvuuJebcE4oxUkeIyp7oAqYb3/72+aSSy5xZdIxYSBhIGFg1GNAK2kjOaXZeOON3VwP+vCHPzyTC0sozzrrrA1VaB4JOjc/+tGPOE2QMJAwkDAw5jCw2267mQ033NBoCS6+8dl1xGleNx655IQJE44GGyy3E5Ecc89FmnDCQMKAh4HTTz/d3HvvvUZiSC2yx88ia4EVV1xxfXGT01DczJo1yzz66KNelXSaMJAwkDAwtjCA+PHhhx826667LsRyhW222eai8S984Qu3Bg1ot5PiZmw9EGm2CQMJA3EMsLqGWALiKrcZL+q5AReYACVIGEgYSBhIGDDIJ83vf/+cOaVo5EbjxVouB2ISN5kej4SBhIGEgfkY8Gji8hDKJcl65JFH5pdIZwkDCQMJA2McA27pLRq59Hjhwu7dRpmTIGEgYSBhIGHgOQyg1HkeJkAoEyQMJAwkDCQMNMFAIpRNkJOyEgYSBhIGwEAilEKCTKTMtttua0466SQzb94886IXvSg9HQkDCQMJAzkGxjShfNnLXmaOPPJIc/vtt5vvfve7Zo899rBblxZaaKEcQXU6gYDj5WSttdYy73znO+1Y3/zmN5sllliiTsPs2ViuvPJK89RTT9mPWc866ULDf/nLX6x5yVjY5YZPCExpmPNohjHrhPeDH/yg+dKXvmRe8YpXNNxfbnoddye97W1vM7/85S/ZKdAwXncBsT///PPNiSeeaP72t7+55FF1hPN3v1E1sTSZ2mNgzHGUeAg57bTTrAu5kEhyt26++Wbz9NNP1+7GaT9+TiT/+c9/mhtuuMESzhtvvNGO99WvfrXZd999bfquu+5au/GnAQ0nBl7zmteYXXbZZTgH38VRjylCCTfyne98x7pSKsMhXFvd4ROf+IRZffXVzdvf/nYzceJEgwhhzz33NP/6178MYoOvf/3rRu6h6j6NNL6aY2DGjBl2dXLUUUfVfKS9H96YIpTHHHOM+cAHPtAUqz//+c+b5tcxE1HBySefbNZbbz27P5Xl+QknnGAWW2yxOg43jWlIMJCen/k3aswQyve85z1mn332mT/zyNmDDz5ozjvvvEjOcCQhUJenejvYxRdf3MhDc3Tgr3zlKw0fDfb333PPPVYQ/61vfcuss04xRNJyyy1nzj33XPt773vf29AeHDpe8MmHw/UBUYCr95a3vCXP2mijjWw6slTgfe97n/npT39q7rrrLvOb3/zG7LfffgbxSKeA01VWDX/961/t3HBucMQRR5iXv/zl0Sbl8MAwr3POOcf89re/tXX+/Oc/m29+85t+eIBo3c0228w6uGbst956q/XlKm9c0bJVE/nIYYFx4YUXmltuucXiBSXW/vvvbxZeeOFoM4hawDW4Q0TzyU9+0uKScWHFsfXW1u9NtG4scc0117Ttvfvd77bZiy66aH4vP/vZz8aq2DSeh6lTp9o90sjMUfTggacZLLvssvajDs4RKeGc5+ijj7ZhGprV63uevJln/BQ7IlPno/KnFy/TiyM9TXM4/PDDazv/d7zjHfng9SKVjlMEMtMuK1v2+9//fqGctOWZtmblbf33v//Nz7UTIdML2VBHhCTTnldbRl7wG/ImTZqU1xUxasiT81Ob97///S9jTO7ZEvG26RITZHqp8vr+yfe+9728vKvHUYTUFpN4JJp/3HHH+c1k/tzuvvvuTGKKQj05aM3rSKOePfbYY/k1eFp11VULdRhL2dhFnHJ8SesdrevPyT9/wQtekOlDnffP/QB/DiSPzkRYCm1q9WCLzJ07NxOBdcUbjgcffHChnt+3fy6moqGuf0EfflkRQ5st2X7mzv3ykvdnm2++eUMdV1/WG9lDDz1ki3OvuEcOmKtEStF6rn6vj7xzjj4S9mHUE8oddtjB4b/0yE0a9I1pduOrEkrauO222+w8r7/++oYHjZdMX22b96c//SlbY401bL4E9tlVV11l03k5N91004Z6Z5xxhs278847G9K//OUv23T+xI015Imrs3niFhvSt9tuO5tOP7xEtC0uM5PPv0wcsc3j713veldDPebVjFDuvvvueV2JITItGzNxZ7bd//znPzZP1gCZuLKGdsWBZRDYVVZZJeOjQD+S/WYKpGfrxIi2uFZcX9t8ceXZBhtskC2zzDIZc5PD13wc7RJKcfl5XQix5M0ZxFMyaYsrMsVd2nn5z8rMmTNtPYgqP60q7BzEaeaE6PHHH8+WXHLJhrn7bfjn4iAziJisKGy7PDNc81NcrYY2fOLIOzRlypRMIqBs+vTpOZHnvvrtc04fd9xxh21f3HD24he/2JZ5wxvekPGcAbJrLtQL2+nl9ZgjlFdccYVFfLO/sq9eL29EO223QyjlHspOFYLp93H88cfbdF5yLZUb8njRFdvY5kM0/XqOuJGpJXWeB+GB27zpppss4aAN6kGg/vGPf9i2tAzMy5O31VZb2XT+4H78frTky/MgXn4e52WEUku+nIu79tprc4Ln6n/605/O24XouPRmR4kGbB05iykQpp/85Cc2D+5z6aWXbmjP51DbIZS04/Avm96GNhmn4xrpGE7eH7tsge14+Dv00EMb8hxnTx4Mg1+v1bmUglSzuC0r6xNKLbMb2pf4wtbnT/a/DXkHHHCAzYMo8kHw23cfPcneM9kON+T55Xp97hPKUS+jJCRlKzmJvn6jKpgacwbQgvuAPBC4+uqrzR/+8Ac/y7q+/8EPfmDT3vrWt1pNuivw4x//2GhpZC/RtAOrrbaawXQE5RdyMGRryIGBN77xjWappZayhsjI2nzQ25FfIt/0QRxw7iwVGWdVYLzO1OuUU04x+hA0VMW1vzgtm+bG2FBAF1gL6GNpDjnkECNOOZfXvuQlLzHI6BxQThykvUQW6rnismngI0xzdZsdkXe6HWFYLYTgp1HWB3++IU4Zj4NXvepV7rTrR2Tdv/rVrxra5blwEPatD6bNwspEH1j7LPE88XP4E5dpVlhhBdfEQI+jnlCygwUBdxlIdmOF/WX5w5bOw4WAHNBSKB++lnD5Q4fAPAZajttkFBz+g40LPhQKgCOUEBXgF7/4hf1x7tJQqAC/+93vjJZX9jz298ADDxSSUagBCy64YCGvLIFQow5icyMevcNF+OJB4LE/Jf/iiy82mMKg9PMVWygpHKDcctexvihHf+1CqzmIazfOw1c4B7+vEKcOn5SByPcKJN4oNO2PJezbzVdcrjVBYpOE+11wwQV5W+5ZzhMGdFJOQQY0oG53K9lTtEm+gHvttZeRwiOaP6yJaCohioDPTfgG62UG9e5FpK7P+XGtJZYN48kOIWCTTTaxRwil89unZaflLB0H3wluw35tJy3+3Hwp5jjHsIqbW9g+VgLTpk2z8509e7bVmKPBlszUfP7znw+byYkkGVoqF/I7TfA/5rH7A9fID4uAcA7N+mynbLN2Oslr1rfjnrHUYPNEGWhpXpbV1/RRTyhDkwq+sCxjvvjFL9Zyq+JI7j4Ew5lvsFRm/7qDJ554wkjDaM1kXJB3l+eOr3/96+0pL2TICV500UXm2GOPtctqDNzXX399IxmocVwoS3lMhFiSO27M5wxcH704YgbjgL3w4RKQZ0BWHbbI3//+d1fULLLIIkayMnstpVLDDhRWIjG4//7782T6igFih3bBcbzU4/74/ZDGktR9EPw5kDeMwPIaO02I5Pbbb1/7KYz6pTfyOPZ0s8SWJtVgQwgxqeN+7pE8LSxVkcWtvfbathnsFCFkPmCvCLA0ZgnpAw+tk2FCaByX6Mpgl4hdHxzN3nvvbW36pBF22QZCCrz//e+3LzXLKLZX9gOQcznuTjGYC12yS8ktl5G3OmAJ6z6kIXEtW96ynGQZDGCniqjDB7hqPiQAy/qq8LOf/SwvGpvDRz/60Tzfn0Oe2IMTt5zm2RiJbWtsaKxEAJ5Fh69YubqkDRWhxJiXh16mEza0LlwhxrUs9ZCrxYCHChkUBtaXXXZZw9KM5Q6cEQJ8DK6lzbQ/lmAyubBbHfmS1w1QXGBQjhD8TW96kzU0Rl42efJkO9RLL73UfhjCcTMnlqDM+6yzzsofUF525g+HBXzhC18Iq9prZHiAM9z3l9aOUHI/IBB+nq3Uwz+UVk7ZIY2wkZY7J1LgBwNmACNo5u0A8YsDlDxu+YtRPJ6kHDgi666dsbzMbQwfC8ftIfaQrakrlnOAeUKTEz4qDocYkGN07oA5YUwO8OF3HzyX36ujW/ayTOYd4pkrM9xvdwzsHGPVQ5vMB9m3I8bcB2mcG+Tk7bbf9fJ1t6PEWBmTB9/GTrKPAmjpkmHXF5ooCGFZ+JOcLfva176WaRleaCeWgMkJZhaDNlWIjc1P0/La2tDpxS7M2eEAUxktrW01zC+wA3Q2gyRKZldaV3LJvDstnRrMcHzDdAphi+j69I9bbrll3kbMVhJTI0BEo1C/zDyI9qUsyHwzMAy/tazLje+51xIJFNp09p70SR23MUEfHpIsSIvfUE8vdIbhdQx4Ds8880ybhc2jP/dW55gI+c855lf+tWSnmZiFQpuSpeZD0ceuIR/bYAeSxTbktRoPNo3YZfrAO+bXc+ZBjNNP59x/XrbYYotC/k477dTQPgb//jsZbn4I2+/1tW8eVFuDc8ljLIH0X2L/hjU75yHXFziT5ja/Odj/gXj/BWjWRiwPmy/sAHt9g2LtizPKJAfMeHnYzQCRkxwr09avjJddiqlMX/tKY8Og/PLLL8+NmHkZtBQq3UHhxsOHAkN1xiCHCYW+sNMkD+ILMXH1/CMPH8bp/GKES0tQ2wY2eH49zpkn/Yc7hFw5iOVhhx2WSYaX3z6MpU899dSGZ8GV54jhs7jM/GNBeXGgtjxz4Sefn4Wx0JdWNPmLjfE8xF3cZYbtKPXEVRfq+X3HziFs2JDyIXIgzjebNWtWww4nv6643xynoUE983PzCG1a/TbKziWOydh1A2g1kmm10TAn7Du5lzHDfD6Wrm82FcT6kKjI7kZyBNLt0MGWVBx6tE6snV6k1Z5QYv2vPbruORnRkYeMXzcBblTLg4HexG48GMyBF7OMqHWjj0G1IXFCJnvSyvdI4oKOd2axC6gXz4NsOLOQQxwUPiHAvZijP59Brtj8cbhzn1BOUGKtAGUEpijIf7oByPG6Dbg5w74LOZIzxO52H/1oDzOU0Ci9H/32ow/tmmmrG31IO8ZFqPhqq+MmhZ0ypUmRvmVpC2TP+8J7fV0hrgEZ0GjlgMAKdrtFJHs5DTzOfPWrX+1lF6nthIGEgZpgoDaEEhMBtKr+drGa4Kh0GB/60IeM22FQWihlJAwkDAw9BmpDKCWsNmW2a3XEMuY4+O1zNnV1HGMaU8JAwkB3MFALGSU2VL5BbXem1rtWcAbLFr5O9vT2blSp5YSBhIFeYaAWHCUeqIcF4CAxTk5EcljuWBpnwsDIMTBwQsnOCXZCDAOglSPMrWzthmG4aYwJAwkDXcLAwAllbF9rl+bW9WbYMonrsAQJAwkDYwsDAyeUOFEYBsBWDucaCRIGEgbGHgYGSijRcuPoYhjgG9/4RsGjzjCMO40xYSBhYOQYGKjW2w9jOvKp9LaFMKRBb3trv3U5s4h6BcdfJJ6BEnSOAcJSEA8eT1OEucCDDna/7P7Bzyf+IQm3iuswxckxihfUeWepZi0xMFBCOSzG2ji8/fWvf13LG8igUIgR9ycGKJ7kIcrEvGbHyqe0+RiAQMpBhfWx6VyAzc81hng6/HDUS9weTNzwsH7aaacZBcjyi6bzIcfAQJfeflyWOuMRrsyFEqjjOAlbUAb4+yvz1l1WJ6Ubs/XWWxtFs7T7+WNEsgxHeCHH0W2C0YWBgRJKXuJhgLovpZoRSvDbKn8Y7kE/x4in93POOafj7bQummXVMUOIh0VWX3VOo63cQJfeoRv9uiK3zstW4tzgTMQH7D3xSu0A7gjP48TCSdAcA4QKwQu6i0/jl2ZlQRwg5JF4jcLzOV6kJk6caHdq4XmepTdyylZACApCk+BchdCtiHaGxQKk1dxGY/5ACSWurYYBXJzsOo7VDxnA+HDNRbxpwgk4wNUc0ROJLZOgOQaIvIjc0QeIHxE75Uy4NAIioUggfIg5WrmuY9MCwcz8j5nfXzqvHwYGuvRGYzgMEAbiqtOYw2W1wiFEOZqQoNZpDnUZC4QL7XYIn/nMZ8wpp5xSSiQpD7dOzCUXBTNsw7/GjWAikj5G6n8+UELph+isM6pY3hLlsG6AHarCFDQMi1je8+bNKyifIADtRAVsaHSMXKy11lomXD1gAnTSSSeNEQykaZZhYKCE0kV5KxtcXdKRRdVRcww3GRI/CCW7iBTHpAF9xLWGECQox0DMGz4fcxcKt7xmyhntGBiojHJYCCUPAWFy+xVPuepDFy678WikwF62OstAbPt8oHxIQP388HyDDTawsk0/nTCjvshkvfXWM9ttt51VaKAIwRAbKwFF5bOhXH/4wx9WIjTEww7Hy5ZRPzwA7vjoC6NviJrrCyULYWMJ9+qX98dd5Ty2HGaZjPxxpIowZMYu1Cs4C0FxoqIhhon3XeWeoTXffPPNDSFzUTChWGLcCkBneM8ICYtjbIzjqwCmezim9kEBv4yChdkklF3YjW6//fZmlVVWsWn4bWA10wxYBfEcbrbZZja2vCJP2nvGM6OomYY+CLc8kvvYrP+O8wYZrlYPTDdjfvW0LULB6iajfarFj9CmRMXzQUQpH5s4YD/LnhOKtZ3xE7o2BKIM0gZHIia2gltuuSUj6mOrfonuF4K4YFuPYHN6AcPswjWhbkcSuY9IgTEgxG6r8bfK98POxvooSyO8cLO2iTSqmOaFZyHWHmGKzz33XHvvmrVJXuzdlJzbjoWIprIxLXQhDX7pWAnARqhbolW2AqJobrzxxqVttRp7t/L94GIDXXrjiWdYgnMho6yTUwxMfuAYfCAomwM03AoB6i7tkZ1QcGNVIXZvsH1dY401jGJsGz3MLZtaaaWVrHJpzz33bFq2rC9ksJjObCiOsxXAlcH1KwZ7q6LRfPqJLbNFiIxiXEfrDDIRe084d+YbPguxcSGmgSNX2GPLfcbKuLTY/cCcb4kllrBc4+qrr+6KtjyCOyIC7LPPPqaK8T5cJxzwxz/+8ZZt96tA45vWr16f74clnFsq9rnrjrrjwdxhhx06qtvtSuGym6Whvx8d20+WoiG0o/2OLX9QbGFL2M5mAV5QArFNmTIlHE5+HXsxWdKdf/75domdF2xxAsFQOGErKmlRtJBNpMHZs2cX0lnm85wefPDBlV70QgM9SNhpp52suEHxxaOts3W1LHIiBE8xx6MaftdY7N5TT1xhW8bxfLwuu+wyg1jGB9pHnn7eeefZPfLhB4pn5uSTT7ZOsv16Azsf5NJbk86OPfbYVpx4rfJZgsOSM/ZB/VjGiLA04OWqq64qjIelUAjiJgrlyuYhI/WweiZFUZ7GUk4vXDZ58uRM8syMJap8dmaSN+Vl/BPJUEvFF/vuu69f1J77fSFmENHMJCu2fclIOzvmmGOyBx54oFCPBOq6pXvZ/GLpMgXLRGSibZKI+ELhijMRqMp4pB/JKDMRWvvTB63QvjiuPN+V46jwzYV+pJTLRFgKbTDuvffeuyE+uT5sGXHouVchPPLIIxlijRgetPoIi5e24wqGS2/JMTN9YFx2fjz11FMzyWsb+uWZlglWXsadSJk2sNjm/tIbhwkZv04eqhiC200Tl+ZwMjRHGRRnMi5uuNHtznsk5SVEL+DqwAMPLIxHyokM4hQCL0+V/iEIZQAhmjRpUrQdLc+yuXPnRqvOmTMnWkcG3dHyJMopSanMSg4pMnEs0brymhTtq9XckanGCJHfCQT68MMPz6Q0abuP2AeID06rcZEP8UEWG8Jdd93VVPa4yy67hFXstTweRftFDhmCL1+89957M4lTMspNmDDBEmftNmpoa9q0aWETVk7ZbJ7csxBkx9rQbrP63cyrFaFcZJFFskcffTTETe2vtVsjgzhJ5tL3m6i9xAX8wAHEHhI+giHAqcTKhmkxgkxbzL0VV61lWlTgDyesZVihfziuGFBeu4oK5f2xaidNBkcWAsSuE0JG2yiFINCtgBUGqyI4In9Mzc5HQih33HHHwpDgFiXDbdm/fKoW6pIg93GFuhI3RMuSqC2cmawBCnX8OXP/YSh8YDUDoffLhecS6WTaXeZXs1x8WK4f17UilEw49jI3YKrGF9dee20ms4ymN7+bN5UPCy+nD82W0zI094vacyliKo2XZW4MtJWvUv0yLXJMkyv5ZayrTHKqSn3BBcYATrVT/LMM177tWLOFNMQNW2yxRaW+RkIoed5CkMy4Ur9w3zGm5Oyzzy7UZ2kcAz6Sq622WqF8iGO5mStUl7lRy3q0I4ckhbpSCFWqG45jJNc+oRyoMkeTsKDlmDsduiNa2SOPPLJv49bLWNglhHKlDNCEs7vEB8m9jJZMflL0nD3OMTj99NNjyYU0mfQYbBxDwAFuCGWOR6r2paW+kSlS2Kx1tltIrJig5axVJkjE0HKfPD4psRk96KCDKrbefjH6wPdoCGjlqwA2lShxQohZL5S5FUS5hga7FWDT6QPKm6peldDkhzDozRK1IJSYdKClG1bA20y/INR2028zQonmEyLiAxpFzIs6AbTr4moqV4150oFQVwGIZ9VgbmJBjG8e5dqv2pcrHztivI+xOx9FCHdMI0w98Dpjxgwj2W6smRGnsTuMPnzAWoAPUlXAmDsEtPqyi21IDvtxmb5lhUsLj9QNP4aSaVoTKwheqx874UJYeeWVw6S+Xg90Z46bKTcbk46pU6e6pKE58jL3iyPGlpOY4j7A9eGNhl8ZLLroooUsCG4ndqE88KEpR6FxLwGbvRDgjKoAHF0ZVxurP5K+Yu2FaRBtKUXMoYceat3WSYRgcJcWwvHHH28/TjKcDrNGdB0jFtLClxLuWGcxHFEO851bb701r1JGKNk90wrYFeR2IbmyK8g2ssoOI1c+PEoGHCb19boWhJIZszVuv/32M2V2YX3FShud4dIM4tEPkByu4AKMrWRSzrTdPV98OIl2x162RC4bQGj0TjmIC0S/FcHtRl84uZBWtquhMO677z77UZeZi7XzxADfB55hnmXJIv3kEZ9j7B0Cy+l2oKx8aBdbRihl7dCyu5BItqxQoQD3cJBQi6U3COAGVpVHDRJhft8s91hq9Qs6XS7HxodhNgb0vQZWCzEAd92GWF/004u+GDscGPK92267rTCVXjjhDf1k0mmZGKAwoOcTYjgiKyREZYSyTHbp9xdbwfj5nZzHPridtNNpncGS6WDUMrMwH/vYx4bGVx+OGG688cZgFr25hHOUQXdXG2eXDiKPXkLspZHmte0XvMoYY33hKKTKy12l/VgZAs9pT7w5Q454fcCHKQ4f4D67BcwlBFlBhElNr0M3cq5wNwkR9zcE8HDmmWeGyZWv2dI4SKgVoUSmo90W5rDDDhskTir1jZKklxrOcBDsdQ6XNCyDtBMmLBq9RoDOPl8faJMlVzuKtJDz8NuLnYdKAspUfSn72Vds7FXTQmWZq4fnoW4Syth9QvbXDrClMAYyoG9ILuMoGwqVXMTGCSeLA+RhhVoRSpB49NFHGxnVtrWfdBDI166Myi6rujG+2B5ttLxVl/68UKHzXggR8VraEXlAWHFsUJVLi8VuL1MohHhq18XZSPoK+27nukxu186yuAphiq1ecIfWDudKSJAQ4FRRCvlQZTx+ef8cMRpcpc/t4vqNDz0c+DBCbWSUDnk4ysDLSJ2BBxbNZr8AeSIELQTs9qoCcrTrr7++UDxmblQo5CWghIkRJK9IfsoyL7SnI5NwFVUAJwyhB/eyemhFUXaFULWvsF471zGumfpl3GRMSVVFq3v55ZdHlVKxj2hs/BA//EeGcOWVVxY+fCMhlMwvxDsf137IxMO5deu6doSSieH1pqoRbbcQUbUdzFUwEWnHbKVq22XlnIbaz6f/dh0Jx+wtN9lkk0L4A7+f2HnVDxma39B8BsVKzJYv1g9pVfvSdtKCIX67fZWNoVX6zjvvXCiCUbacThTSSYjJ8OC4WgHtxWwm5VAkGjUybI+PrXbVhMn4eyikjTQhZj+LSG3YrFpyPLB9kN+gnGJoIKg/Cz9xLtG9wnr4BwqD2KAv7rUwZ5zmxvDWLE2+KAvtkFC2tUwyzWh5EuVurmn/Iu6Z5LiF+iLu0Xpl2yXZxyxtf7SOmyuei2JOLHxHxq5sq6MUDtZpbatyLh+nLpK/FeapaI6lY5Z370J5ErTrprSO64896DGQyKppXXmDz7SqKFSVXsA6tXDtuyN75GMQ26fv6vhHttpKFl1ognuCsxa/bF3P/S2MA/ce1AxJ7CmNeb8pYL9PCRAnLYP7fpNlhlKYYWy/dDNcuryYp22534/OqRmhFEebHXDAAQUnBzgJwZkG3oVCkFyz1JlGGaGkDcn6sk996lOFF5q+ZCWR4S4sBPpad911o/NyuAiPvmsx9sPj+m3NNdcszJFnQCKBDHdh9BOClBkFN2J+XxCbGMjZcobneldWy9+Mn7t2x5hnJj4ohxxySLQ8/TGfGOALwLXrHxlHDKoSStraf//9Y01YBgiCH5ubGwNONXDbhjs9l9bv49AQShCDY4UYtxC9Az1MxDsNX+V+3yz8EcZAuzQ6Ggv+IkPQXvCMBzOcWzNC6dqQ4D6T81Xrq5AwA/fcc4/LKhzpO+zDXTcjlK4hHE/QB/4V6VMyQJdVOB5xxBGlfbk+w2PMWQUN8/zdcccd9gXnQxN6t/E7h3C24rbpV3Juv1p+DndKnuLcWE419sxBxMp8fhKiQdYYmew4M8WwyU488cRSZgNvQiEO3HWZ96B2CCUfFDjIMgCn2rCRzZo1K5s5c2YmE6tMcX0yydKthyrqdbJycnMY6XGoCCWT1fa86Je77AZ0O52XX04kSh+qkd6QZvWPOuqownR4kZrVaZanAF6F9kiQUqfQZoxQggsJ/6NtNEuUhr7AmfnjjBFKiMXVV1/drNloHo5x4Tb99qucSzYeba9qopQYGcS2Sl977LFHpWbLCNM666yT8ZHqFPAYpD3VpWPtBqEED7JtzWQD2ekw7UdJ1hml46yC607L+ISylsocTawB2Ca4k1zft9ry5iph6oARsJzr2khv7GjANIHYHYRy0ENS6ibfteGOeL8hGuHtt9/ukvp6jO3GqeqFJTZQYt3Eol9W1X5jD4eZ0c033xxrPpomzsVq7dtVgHG/0ej6e5CjHTyfqLfRiIOyUf7E2TUrGs0rC50QLRwkYgOMXepXvvKVICd+ibKyilIrVIa51q655hrreEIcpEuqdASn06dPN0RM5F6WwUi03n6bmB4RcfG4447rSAGKidHEiRP9JgdzXldljrBR+IoooFEmE4no1wknoQpUn/GljdUN03D2iiwND8/Id0JAxoZAXg9qpfbC9rtxXaZ8aeXItlXfil8TTtfK+VCg+XVjHCUKAcogrKcdaXALbZEATuE8iQbpt1l2HuMoRYxtXe4V9xYRQQxY7vJcyMNPpb7KxkA6HDc+MJuJENwYkJ3y/KAMa+WQNtYnHJ3sYKNKL/oAh6uuumrTOTk5bSwqohsnRxQr+BElamNsLGGatPB+9fy8jMMN68euZctrRQEsuVsBZVCs4eu1DhzlOAilJmUdK8Q4DfLqBjghkOzSxi5mlwdfVaIOYoPZCbDdDENcvJ7o4bR+DbFZq8rBdtLnMNQRoTSSCTYMFc5aD3yeBscD505cabwCYXwtImMDR3GsCiKUhcBe+Jf0d5JgV0lf9E9f+jjavubJzViZzWLV/mPlZAlizWkw6oazYRsppj30i10q7ubaMSqP9UEaWy/hRpkXdqq0r1gxNtJluGOmrA3SGS8xwyXDNBjrY04kWabl/okw2QmX3ay/keRxX/nh6IP5g0dwKwJp379e3M92x6ult5GIxFar3c6cKpOBMLa75GjWLu68iAaXoH0MsFxtx/C9/R7m18AB8UjEDvNbqnYG49AP5oHlaRU/j61GzVjlHbxVsVrkI7ppR3wz6EEPhYxy0EhK/ScMJAyMbQwkQjm273+afcJAwkAFDCRCWQFJqUjCQMLA2MZAIpRj+/6n2ScMJAxUwEAilBWQlIokDCQMjG0MJEI5tu9/mn3CQMJABQwkQlkBSalIwkDCwNjGwARZyD+p7UoLYkybIGHAxwCB6EMP6mXevP16nZyzVTTsKxZSoJO2U52EgU4w4NHEJybIw8e9IpYryktJJ22lOqMYA8Rw7lecE7yvxzywj2L0pqnVHAOOJoqRvHu8iKT19sA2rQQJAwkDCQMJA89hQB7D7Im2Nd8GobyUK/k9fC43/ScMJAwkDIxxDMgLe+61SDTy4vHyPnKBcJLh1EDeasY4etL0EwYSBhIGjJk0aZKBWAqe0dL7gvFyinuTWEvrImby5MlGrp8SnhIGEgYSBsYsBgjJ7KKeips8XXTxdmseJH9vU4WVJ1iT77bbbqZbTjvHLKbTxBMGEgaGEgNwkUQPxaWfiOTDcv02jYmMc7ORX8ptdY6vsXFoH/HU3Kl/R9dmOiYMJAwkDAwLBoiCAJF8Pk77MwrtsdWUKVMuYfw5oeRCxHI/UdGZ4ijHP/TQQ0bR+axD3HZd+NNWgoSBhIGEgWHAAM6nN910U7Plllu62PBPiQ7uqiX3WW78DYSSxDlz5mwlmeWZIpaLcY2Xb+zp8DiM5+VmcTYonyBhIGEgYaDuGMCTPBwkXuEVbsNIqe2GfKdOdpDH/atdAscCoSRRsVAWl7HloaKqu8sgfWHSEiQMJAwkDIxWDIjWPSjm8DjFZzpBnOXj4TyjhNIVUryUhbTsnqQGNlTacjouI25zQZefjgkDCQMJA0OKgcc07jtFIO8UXZursBRXKHLr02Vz+T/Dyu+F8GKWIgAAAABJRU5ErkJggg==";
    const AppStoreBadge = ({className}) => (
      <img src={APP_STORE_BADGE} alt="Download on the App Store" className={className} />
    );

    // --- Safe Hashing Utility ---
    // Two-player game traffic between devices. It rides the same retained
    // doorbell/msg/<hash>/<stamp> channel as messages (per-device MQTT ACLs only
    // allow publishing there) as "GAME,<pipe-separated data>,<sender>". A device's
    // friend list can include this parent's own ID, so one can land on the
    // parent's inbox (or a child's). It is machine data, never something a person
    // should read: never stored, shown or counted -- only released from the broker.
    const isGameTraffic = (action) => action === 'GAME';

    // ---- Date dividers (Chat and Log) ----
    // `ts` is the raw epoch ms behind the display-only `timestamp` string.
    // Messages stored before the field existed carry the same value in `id`,
    // so fall back to that. Anything below 2020-01-01 is device uptime
    // (millis()), not a date: it returns null and gets no divider.
    const MIN_REAL_TS = 1577836800000;
    const msgTs = (m) => {
      const v = Number(m && (m.ts != null ? m.ts : m.id));
      return Number.isFinite(v) && v >= MIN_REAL_TS ? v : null;
    };
    const dayStart = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
    // Calendar-day label in the viewer's local zone, computed at render so a
    // "Today" never outlives midnight.
    const dayLabel = (ms) => {
      const d = new Date(ms);
      const now = new Date();
      const diff = Math.round((dayStart(now.getTime()) - dayStart(ms)) / 86400000);
      if (diff === 0) return 'Today';
      if (diff === 1) return 'Yesterday';
      if (diff > 1 && diff <= 6) return d.toLocaleDateString([], { weekday: 'long' });
      if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
      return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
    };
    // For each item, the label to print before it ('' for none). Compares with
    // the previous DATED item in display order; undated items never open a day.
    const dayDividers = (list) => {
      let prev = null;
      return list.map((m) => {
        const ts = msgTs(m);
        if (ts == null) return '';
        const day = dayStart(ts);
        const out = day !== prev ? dayLabel(ts) : '';
        prev = day;
        return out;
      });
    };
    const DateDivider = ({ label }) => (
      <div role="separator" className="flex justify-center py-1">
        <span className="text-[13px] text-muted">{label}</span>
      </div>
    );

    // =========================================================================
    // VOICE NOTE PLAYBACK. A walkie note lives on the server for 7 days; msg.text
    // is its id. Two steps: a 5-minute pass for the OWNED device (cached per
    // device until ~30 s before it lapses), then the raw 16-bit LE 11025 Hz
    // mono PCM. Decoded notes are cached per note id so a replay costs
    // nothing. Only one note plays at a time, module-wide.
    //
    // It plays through ONE <audio> element, not Web Audio: on an iPhone, Web
    // Audio with no microphone open is silenced by the ring/silent switch, so a
    // note "played" with no sound (Sam, 2026-11-15). Media elements are not.
    // iOS only lets an element play inside a tap, so the tap first plays a
    // tiny silent clip on it, which unlocks that element for the real note
    // after the fetch.
    // =========================================================================
    const VNOTE_BASE = 'https://app.dotdashdevice.com';
    const vnoteTokens = new Map();   // device hash -> { token, exp }
    const vnoteBuffers = new Map();  // note id -> { url, duration } (a WAV blob)
    let vnoteEl = null;
    // 0.01 s of silence as a WAV, for unlocking the element inside the tap.
    const VNOTE_SILENCE = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQQAAAAAAAAA';
    function vnoteWav(pcm) {   // Float32 [-1,1] -> 16-bit mono WAV Blob at WIRE_RATE
      const n = pcm.length, buf = new ArrayBuffer(44 + n * 2), dv = new DataView(buf);
      const str = (o, t) => { for (let i = 0; i < t.length; i++) dv.setUint8(o + i, t.charCodeAt(i)); };
      str(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
      dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
      dv.setUint32(24, WIRE_RATE, true); dv.setUint32(28, WIRE_RATE * 2, true);
      dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); str(36, 'data'); dv.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.round(pcm[i] * 32767), true);
      return new Blob([buf], { type: 'audio/wav' });
    }
    let vnoteCurrent = null;         // { stop } of whatever is playing now
    const PlayIcon = ({className}) => <svg viewBox="0 0 24 24" fill="currentColor" className={className}><polygon points="6 4 20 12 6 20 6 4"/></svg>;
    const StopIcon = ({className}) => <svg viewBox="0 0 24 24" fill="currentColor" className={className}><rect x="5" y="5" width="14" height="14" rx="2"/></svg>;
    const SpinnerIcon = ({className}) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" className={`${className} animate-spin`}><path d="M12 3a9 9 0 1 0 9 9"/></svg>;
    const fmtDuration = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

    // `send` asks for the SEND pass (this account -> that device), a different
    // pass from the play pass, so the two are cached under different keys.
    async function vnoteToken(user, deviceHash, force = false, send = false) {
      const key = send ? `send:${deviceHash}` : deviceHash;
      const hit = vnoteTokens.get(key);
      if (!force && hit && Date.now() < hit.exp * 1000 - 30000) return hit.token;
      const fail = (status) => ({ friendly: "Couldn't load this voice note.", status });
      let res;
      try {
        const idToken = await user.getIdToken();
        res = await fetch(`${VNOTE_BASE}/vnote-token`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(send ? { device: deviceHash, send: true } : { device: deviceHash }),
        });
      } catch (e) { throw fail(0); }
      if (res.status === 429) throw { friendly: 'Too many tries. Wait a moment and try again.', status: 429 };
      if (!res.ok) throw fail(res.status);
      const j = await res.json().catch(() => null);
      if (!j || !j.token) throw fail(res.status);
      vnoteTokens.set(key, { token: j.token, exp: j.exp });
      return j.token;
    }

    // ---- Recording a voice note (hold-to-record) ----
    // Same capture chain as the walkie call (mic -> worklet -> resample to
    // WIRE_RATE -> low cut), minus the framing. Must be started inside the tap.
    const VNOTE_MAX_S = 10, VNOTE_MIN_S = 0.5;
    function vnoteRecord() {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC || !navigator.mediaDevices?.getUserMedia) return null;
      const ctx = new AC();
      try { ctx.resume(); } catch (e) {}
      try { if (navigator.audioSession) navigator.audioSession.type = 'play-and-record'; } catch (e) {}
      const mic = navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const chunks = []; let total = 0, stream = null, nodes = [], released = false;
      const rs = new LinearResampler(ctx.sampleRate, WIRE_RATE, { cutoffHz: 4500 });
      const hp = makeHighPass();
      const release = () => {
        if (released) return; released = true;
        nodes.forEach(n => { try { n.disconnect(); } catch (e) {} });
        if (stream) stream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
        try { ctx.close(); } catch (e) {}
        try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
      };
      const onChunk = (c) => {
        if (released || total >= VNOTE_MAX_S * WIRE_RATE) return;
        const out = highPassProcess(hp, rs.process(c));
        chunks.push(out); total += out.length;
      };
      const ready = (async () => {
        try { stream = await mic; }
        catch (e) { release(); throw { friendly: 'Microphone access is needed to record. Allow it in your settings and try again.' }; }
        if (released) { release(); return; }
        const src = ctx.createMediaStreamSource(stream);
        const sink = ctx.createGain(); sink.gain.value = 0; sink.connect(ctx.destination);
        let node = null;
        if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
          try {
            const url = URL.createObjectURL(new Blob([voiceWorkletSource], { type: 'text/javascript' }));
            await ctx.audioWorklet.addModule(url);
            URL.revokeObjectURL(url);
            node = new AudioWorkletNode(ctx, 'dotdash-capture');
            node.port.onmessage = (e) => onChunk(e.data);
          } catch (e) { node = null; }
        }
        if (!node) {
          node = ctx.createScriptProcessor(1024, 1, 1);
          node.onaudioprocess = (e) => onChunk(new Float32Array(e.inputBuffer.getChannelData(0)));
        }
        if (released) { release(); return; }
        src.connect(node); node.connect(sink);
        nodes = [src, node, sink];
      })();
      const collect = () => {
        const n = Math.min(total, VNOTE_MAX_S * WIRE_RATE);
        const pcm = new Float32Array(n); let o = 0;
        for (const c of chunks) { if (o >= n) break; const k = Math.min(c.length, n - o); pcm.set(c.subarray(0, k), o); o += k; }
        return pcm;
      };
      return {
        ready,
        stop: async () => { try { await ready; } catch (e) {} release(); return collect(); },
        abort: () => { release(); },
      };
    }
    // Peak-normalise a Float32 recording to `peak`, gain capped at `maxGain`.
    function vnoteScale(pcm, target, maxGain) {
      let peak = 0;
      for (let i = 0; i < pcm.length; i++) { const a = Math.abs(pcm[i]); if (a > peak) peak = a; }
      const g = peak > 0 ? Math.min(maxGain, target / peak) : 1;
      const out = new Float32Array(pcm.length);
      for (let i = 0; i < pcm.length; i++) { const v = pcm[i] * g; out[i] = v > 1 ? 1 : v < -1 ? -1 : v; }
      return out;
    }

    async function vnoteLoad(user, deviceHash, noteId) {
      const cached = vnoteBuffers.get(noteId);
      if (cached) return cached;
      let token = await vnoteToken(user, deviceHash);
      const get = async () => {
        try {
          return await fetch(`${VNOTE_BASE}/vnote/play/${encodeURIComponent(noteId)}`, { headers: { Authorization: `Bearer ${token}` } });
        } catch (e) { throw { friendly: "Couldn't load this voice note." }; }
      };
      let res = await get();
      if (res.status === 401) { token = await vnoteToken(user, deviceHash, true); res = await get(); }
      if (res.status === 404) throw { friendly: 'This voice note has expired.' };
      if (res.status === 429) throw { friendly: 'Too many tries. Wait a moment and try again.' };
      if (!res.ok) throw { friendly: "Couldn't load this voice note." };
      const raw = await res.arrayBuffer();
      if (raw.byteLength < 2) throw { friendly: "Couldn't load this voice note." };
      // The recording is quiet (the walkie plays it ~x12 with a limiter), so
      // scale the peak to ~0.9, gain capped at 16, then clamp.
      const flat = int16LEToFloat(raw, 1, makeHighPass());
      let peak = 0;
      for (let i = 0; i < flat.length; i++) { const a = Math.abs(flat[i]); if (a > peak) peak = a; }
      const gain = peak > 0 ? Math.min(16, 0.9 / peak) : 1;
      const pcm = new Float32Array(flat.length);
      for (let i = 0; i < flat.length; i++) { const v = flat[i] * gain; pcm[i] = v > 1 ? 1 : v < -1 ? -1 : v; }
      const note = { url: URL.createObjectURL(vnoteWav(pcm)), duration: pcm.length / WIRE_RATE };
      vnoteBuffers.set(noteId, note);
      return note;
    }

    // `device` is the user's OWN device in this entry; its hash authorises the pass.
    function VoiceNotePlayer({ noteId, device, user }) {
      const [phase, setPhase] = useState('idle');   // idle | loading | playing
      const [err, setErr] = useState('');
      const [dur, setDur] = useState(() => vnoteBuffers.get(noteId)?.duration || 0);
      const me = useRef(null);
      const alive = useRef(true);
      useEffect(() => { alive.current = true; return () => { alive.current = false; me.current?.stop(); }; }, []);

      const tap = async () => {
        if (phase !== 'idle') { me.current?.stop(); return; }
        setErr('');
        if (vnoteCurrent) vnoteCurrent.stop();
        let cancelled = false;
        let started = false;
        // Inside the tap, before any await: make the element and unlock it.
        if (!vnoteEl) { vnoteEl = new Audio(); vnoteEl.setAttribute('playsinline', ''); vnoteEl.preload = 'auto'; }
        try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
        const el = vnoteEl;
        el.onended = null;
        if (!vnoteBuffers.has(noteId)) { el.src = VNOTE_SILENCE; el.play().catch(() => {}); }
        const handle = {
          stop: () => {
            cancelled = true;
            if (started) { el.onended = null; try { el.pause(); } catch (e) {} }
            if (vnoteCurrent === handle) vnoteCurrent = null;
            if (alive.current) setPhase('idle');
          },
        };
        me.current = handle;
        vnoteCurrent = handle;
        setPhase('loading');
        try {
          const hash = device.hashedId || await hashId(device.identity.name + device.identity.pin);
          const note = await vnoteLoad(user, hash, noteId);
          if (cancelled) return;
          if (alive.current) setDur(note.duration);
          el.src = note.url;
          el.currentTime = 0;
          el.onended = () => handle.stop();
          started = true;
          await el.play();
          if (cancelled) return;
          if (alive.current) setPhase('playing');
        } catch (e) {
          if (vnoteCurrent === handle) vnoteCurrent = null;
          if (alive.current && !cancelled) { setErr((e && e.friendly) || "Couldn't load this voice note."); setPhase('idle'); }
        }
      };

      return (
        <div className="flex items-center">
          <button onClick={tap} aria-label={phase === 'playing' ? 'Stop voice note' : 'Play voice note'}
                  className="flex items-center min-h-[32px]">
            {phase === 'loading' ? <SpinnerIcon className="w-4 h-4 mr-2 shrink-0" />
              : phase === 'playing' ? <StopIcon className="w-4 h-4 mr-2 shrink-0" />
              : <PlayIcon className="w-4 h-4 mr-2 shrink-0" />}
            <span>{phase === 'loading' ? 'Loading…' : 'Voice note'}</span>
            {dur > 0 && phase !== 'loading' && <span className="ml-2 opacity-75">{fmtDuration(dur)}</span>}
          </button>
          {err && <span className="ml-3 text-[13px] opacity-75">{err}</span>}
        </div>
      );
    }

    async function hashId(message) {
      if (window.crypto && window.crypto.subtle) {
        const msgBuffer = new TextEncoder().encode(message.toLowerCase().trim()); 
        const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
      } else {
        return sha256(message.toLowerCase().trim());
      }
    }

    // --- Broker login ---
    // Each parent signs in to the broker with a login of their own, handed out by
    // /app-login (bridge/enroll.mjs) in exchange for their Firebase ID token. It
    // reaches only this account's parent inbox and devices, plus pairing -- the
    // broker refuses everything else, including another family's child.
    //
    // The shared app login that used to back this up was retired on the broker
    // 2026-12-12 -- its password sat in every copy of this file and could read
    // every account. With no personal login there is no connection; the app
    // keeps asking until the login service answers.
    const APP_LOGIN_URL = 'https://app.dotdashdevice.com/app-login';
    // Only used to probe whether this page may open websockets at all.
    const BROKER_PROBE_URL = 'wss://mqtt.dotdashdevice.com:8886/mqtt';
    // What the current personal login may reach. `personal` is false until one
    // is in use.
    const brokerAccess = { personal: false, granted: new Set(), inFlight: null, lastAsked: '' };

    async function fetchBrokerLogin(user) {
      const token = await user.getIdToken();
      const res = await fetch(APP_LOGIN_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!res.ok) throw new Error(`app-login HTTP ${res.status}`);
      const login = await res.json();
      brokerAccess.granted = new Set(login.granted || []);
      try {
        localStorage.setItem(brokerLoginKey(user.uid), JSON.stringify({ url: login.url, username: login.username, password: login.password }));
      } catch (e) {}
      return login;
    }

    // --- Phone contacts (SMS bridge) ---
    // A phone contact is a virtual friend: bridge/sms.mjs gives it a friend ID
    // (GRANDMA4821) and texts on its behalf, so the device treats it like any
    // friend. The number goes to the bridge once, when it is added, and never
    // comes back -- the app only ever sees the last four digits. See
    // bridge/sms/README.md.
    const SMS_CONTACTS_URL = 'https://app.dotdashdevice.com/sms/contacts';

    // { ok, status, body }. A network failure (the bridge not running) comes back
    // as status 0 rather than throwing, so callers can say so plainly.
    async function smsApi(user, method, path = '', body) {
      try {
        const token = await user.getIdToken();
        const res = await fetch(SMS_CONTACTS_URL + path, {
          method,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        });
        let out = {};
        try { out = await res.json(); } catch (e) {}
        return { ok: res.ok, status: res.status, body: out };
      } catch (e) {
        return { ok: false, status: 0, body: {} };
      }
    }

    // What to tell a parent for each refusal the bridge can give.
    const SMS_ERRORS = {
      'invalid-number': "That doesn't look like a mobile number. Include the area code.",
      'invalid-name': 'Give them a name with at least two letters, like GRANDMA.',
      'friends-full': 'This Dot Dash is full. Remove a friend to add another.',
      'already-added': 'That number is already a contact on this Dot Dash.',
      'pool-exhausted': "We can't add that number to another device just yet. We've been told and are adding capacity. Try again in a day or two.",
      'slow-down': 'Too many phone numbers added today. Try again tomorrow.',
      'not-owner': 'This device is not linked to your account.',
      'no-device': 'This device is not linked to your account.',
    };
    const smsError = (r) => SMS_ERRORS[r.body?.status]
      || (r.status === 0 ? "Phone contacts aren't available right now. Check your connection and try again." : 'Something went wrong. Try again in a moment.');

    // The login is saved on the phone so the app connects at once on open, and
    // still connects if the login service is down: the password never changes
    // for an account, so a saved one stays good. Same exposure as the Firebase
    // session already stored beside it -- this account's own data only. Removed
    // on sign-out.
    const brokerLoginKey = (uid) => `dotdash_broker_${uid}`;
    function savedBrokerLogin(uid) {
      try {
        const l = JSON.parse(localStorage.getItem(brokerLoginKey(uid)) || 'null');
        return l && l.url && l.username && l.password ? l : null;
      } catch (e) { return null; }
    }
    function forgetBrokerLogins() {
      try {
        Object.keys(localStorage).filter(k => k.startsWith('dotdash_broker_')).forEach(k => localStorage.removeItem(k));
      } catch (e) {}
      brokerAccess.personal = false;
      brokerAccess.granted = new Set();
      brokerAccess.lastAsked = '';
    }

    // Make the broker's rules for this parent match `hashes` (their parent ID and
    // every device) before anything is published to them. The server re-reads
    // the account; when the rules change it disconnects this phone, which
    // reconnects on its own with the same password and resubscribes under the
    // new rules. A publish sent BEFORE this finished would be silently dropped
    // by the broker -- so pairing awaits it before its first commands.
    //
    // `exact` also asks when access should shrink (a device was unlinked).
    // Asking twice for the same set is skipped, so a hash the server refuses
    // (its identity record belongs to someone else) cannot cause a loop.
    async function ensureBrokerAccess(user, hashes, { exact = false } = {}) {
      if (!brokerAccess.personal || !user) return;
      const want = [...new Set(hashes.filter(Boolean))].sort();
      const key = want.join(',');
      const satisfied = () => want.every(h => brokerAccess.granted.has(h))
        && (!exact || [...brokerAccess.granted].every(h => want.includes(h)));
      while (brokerAccess.inFlight) await brokerAccess.inFlight.catch(() => {});
      if (satisfied() || brokerAccess.lastAsked === key) return;
      brokerAccess.lastAsked = key;
      brokerAccess.inFlight = fetchBrokerLogin(user);
      try { await brokerAccess.inFlight; }
      catch (e) { console.warn('[mqtt] could not refresh broker access:', e.message); }
      finally { brokerAccess.inFlight = null; }
    }

    // What the device firmware holds. Past these the device silently drops the
    // END of the list -- and new entries go at the top -- so the overflow is an
    // OLD contact vanishing, which nobody thinks to go looking for. The app
    // refuses rather than let one fall off.
    //
    // Contacts are no longer one number for the whole fleet: firmware from
    // 2026-11-01 holds 20 and says so, retained, on
    // doorbell/monitor/<hash>/contacts. Ask the device rather than reading its
    // version -- the walkie runs its own version track, so the same number means
    // different builds on different lines. A device that publishes nothing is a
    // device on the old firmware, which held ten.
    //
    // Three cases, because "nothing yet" is not "nothing ever": the marker
    // arrives over MQTT, so on a cold start, reconnect or slow resume the map is
    // empty for a while and answering ten would turn away the 11th friend on a
    // device that holds twenty. So: the reported number if there is one; else
    // ten if the device has spoken (its firmware marker is in) but sent no
    // contacts marker, which is genuinely old firmware; else null, not heard
    // from yet. Callers must not claim a number for null.
    const CONTACTS_FLOOR = 10;
    const contactLimitFor = (dev, reported = {}, firmware = {}) => {
      if (!dev) return null;
      if (reported[dev.id]) return reported[dev.id];
      if (firmware[dev.id]) return CONTACTS_FLOOR;
      return null;
    };
    const CONTACTS_CHECKING = "Still checking how many friends this Dot Dash holds. Make sure it's on and connected, then try again.";
    const MAX_PHRASES = 20;

    // Text the device can actually carry over the wire.
    //
    // Messages travel as "ACTION,TEXT,SENDER" and firmware in the field splits on
    // the FIRST TWO commas, so a comma typed here lands in the sender field: the
    // device reads the back half of the sentence as an unknown call sign and raises
    // a friend request instead of showing the message. That happened to a real
    // parent on 2026-09-27 ("...looking forward to, or nervous about") and the
    // message itself was dropped. Firmware now parses the sender from the LAST
    // comma, but devices in the field will not have that until they update, so the
    // app must not produce the character at all.
    //
    // "|" goes too: friend and phrase lists are pipe-joined in SYNC_FRIENDS /
    // SYNC_PHRASES, so a typed pipe splits one entry into two.
    //
    // Smart punctuation is folded to ASCII because the Morse table is ASCII --
    // encodeMorse() returns nothing for a curly quote, so it plays as silence and
    // prints as a garbage byte pair on the OLED. iOS substitutes these by default,
    // which is how a plainly-typed apostrophe arrives curly.
    const SMART_PUNCT = [
      [/[\u2018\u2019\u201A\u201B\u2032]/g, "'"],
      [/[\u201C\u201D\u201E\u201F\u2033]/g, '"'],
      [/[\u2013\u2014\u2015]/g, '-'],
      [/\u2026/g, '...'],
      [/[\u00A0\u2007\u202F]/g, ' '],
    ];
    const wireSafe = (text) => {
      let out = String(text ?? '');
      for (const [re, to] of SMART_PUNCT) out = out.replace(re, to);
      // A space, not nothing: "to, or" should read "to or", not "to or" run together.
      return out.replace(/[,|]/g, ' ').replace(/ {2,}/g, ' ');
    };
    // A call sign as every entry point in the app writes one. Used to refuse a
    // malformed friend request rather than write it into a device's contact list.
    const isCallSign = (id) => /^[A-Z0-9]{2,32}$/.test(String(id || ''));

    // "MAYA" -> "Maya", for sentences the parent reads.
    const titleCaseName = (n) => String(n || '').toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());
    // +18005550100 -> (800) 555-0100; anything not North American as given.
    const formatPhone = (e164) => {
      const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164 || '');
      return m ? `(${m[1]}) ${m[2]}-${m[3]}` : (e164 || '');
    };

    // A device's friends in the parent's chosen order. The parent's own ID is
    // always on the list but may sit anywhere in it; nothing on the device treats
    // any position specially (only pairing puts the parent first).
    function friendsInOrder(dev, parentId) {
      const list = [...new Set((dev?.friends || []).filter(Boolean))];
      return parentId && !list.includes(parentId) ? [parentId, ...list] : list;
    }

    // A vertical list reordered by dragging each row's grip. Pointer events rather
    // than HTML drag-and-drop, which does not fire for touch on iPhone. Rows move
    // aside as the dragged one passes their middle; the new order is handed to
    // onReorder once, on release. Near the top or bottom of the screen the page
    // scrolls, so a long list can be dragged end to end.
    function ReorderList({ items, onReorder, renderItem, className = '' }) {
      const listRef = useRef(null);
      const geo = useRef(null);
      const [drag, setDrag] = useState(null);             // { from, to, dy }
      const [shown, setShown] = useState(items);          // optimistic order after a drop
      const itemsKey = items.join('\u0000');
      useEffect(() => { setShown(items); }, [itemsKey]);  // eslint-disable-line

      const scrollerOf = (el) => {
        for (let n = el?.parentElement; n; n = n.parentElement) {
          const oy = getComputedStyle(n).overflowY;
          if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) return n;
        }
        return document.scrollingElement;
      };

      const update = () => {
        const g = geo.current;
        if (!g) return;
        const dy = (g.lastY - g.startY) + (g.scroller.scrollTop - g.startScroll);
        const center = g.mids[g.from] + dy;
        const to = g.mids.filter((m, i) => i !== g.from && m < center).length;
        g.to = to;
        setDrag({ from: g.from, to, dy });
      };

      const autoScroll = () => {
        const g = geo.current;
        if (!g) return;
        const edge = 70, h = window.innerHeight;
        const speed = g.lastY < edge ? -(edge - g.lastY) / 4 : g.lastY > h - edge ? (g.lastY - (h - edge)) / 4 : 0;
        if (speed) { g.scroller.scrollTop += speed; update(); }
        g.raf = requestAnimationFrame(autoScroll);
      };

      const onDown = (e, index) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        const rects = [...listRef.current.children].map(r => r.getBoundingClientRect());
        const scroller = scrollerOf(listRef.current);
        geo.current = {
          from: index, to: index, startY: e.clientY, lastY: e.clientY,
          mids: rects.map(r => r.top + r.height / 2),
          step: rects.length > 1 ? rects[1].top - rects[0].top : rects[0].height,
          scroller, startScroll: scroller.scrollTop,
        };
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) {}
        setDrag({ from: index, to: index, dy: 0 });
        geo.current.raf = requestAnimationFrame(autoScroll);
      };
      const onMove = (e) => { if (!geo.current) return; geo.current.lastY = e.clientY; update(); };
      const onUp = () => {
        const g = geo.current;
        if (!g) return;
        cancelAnimationFrame(g.raf);
        geo.current = null;
        setDrag(null);
        if (g.to !== g.from) {
          const next = [...shown];
          const [moved] = next.splice(g.from, 1);
          next.splice(g.to, 0, moved);
          setShown(next);
          onReorder(next);
        }
      };

      const offset = (i) => {
        if (!drag) return 0;
        if (i === drag.from) return drag.dy;
        const step = geo.current?.step || 0;
        if (drag.from < drag.to && i > drag.from && i <= drag.to) return -step;
        if (drag.from > drag.to && i >= drag.to && i < drag.from) return step;
        return 0;
      };

      return (
        <ul ref={listRef} className={className}>
          {shown.map((item, i) => {
            const dragging = drag?.from === i;
            return (
              <li key={item}
                  style={{
                    transform: `translateY(${offset(i)}px)`,
                    transition: drag && !dragging ? 'transform 150ms ease' : 'none',
                    position: 'relative', zIndex: dragging ? 10 : 'auto',
                  }}
                  className={`flex items-center p-3 pl-1 rounded-control border select-none ${dragging ? 'bg-card border-rule' : 'bg-sunken border-rule'}`}>
                <span
                  onPointerDown={(e) => onDown(e, i)} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
                  style={{ touchAction: 'none', WebkitTouchCallout: 'none' }}
                  className="shrink-0 px-2 py-1 text-muted cursor-grab active:cursor-grabbing"
                  aria-label="Drag to reorder">
                  <GripVertical className="w-4 h-5" />
                </span>
                {renderItem(item)}
              </li>
            );
          })}
        </ul>
      );
    }

    // --- Default Phrases ---
    const defaultPhrases = ["HELLO!", "HOW ARE YOU?", "COME OVER?", "MEET AT PARK?", "GREAT!", "OK", "MAYBE LATER", "BUSY", ":)", ":(", "ASKING FIRST", "CALL MY BASE", "BYE!"];

    function App({ onContactMode = null, ownerEntry = false } = {}) {
      const [user, setUser] = useState(null);
      const [parentProfile, setParentProfile] = useState(null);
      const [devices, setDevices] = useState([]);
      const [loading, setLoading] = useState(true);
      const [devicesLoaded, setDevicesLoaded] = useState(false);
      // True once a devices snapshot has come from the SERVER. An empty list read
      // from cache while offline, or a listener error, says nothing about whether
      // this account has devices, so neither may launch the new-user wizard.
      const [devicesConfirmed, setDevicesConfirmed] = useState(false);
      const [mqttClient, setMqttClient] = useState(null);
      
      const [isWizardActive, setIsWizardActive] = useState(false);
      // A notification tap names the tab that ANSWERS it. Two routes in, because
      // the app may be cold or already running:
      //   cold   -- the service worker opens /test.html#monitor, read here
      //   warm   -- the service worker focuses the window and postMessages the
      //             tab, because an open page never re-reads its own URL
      // Hash carries "<tab>" or "<tab>:<who>", where who is the sender's NAME+PIN
      // for a chat and the device hash for a monitor alert.
      const parseHash = () => {
        const raw = (window.location.hash || '').replace('#', '');
        const [tab, who] = raw.split(':');
        return {
          tab: ['chat', 'monitor', 'tutorials', 'settings'].includes(tab) ? tab : 'chat',
          who: who || null,
        };
      };
      const [activeTab, setActiveTab] = useState(() => parseHash().tab);
      const [childOnlineStatus, setChildOnlineStatus] = useState({});
      // Walkie hardware per device id, from the retained doorbell/score/voice/<hash> marker.
      const [deviceVoice, setDeviceVoice] = useState({});
      const [activeChildId, setActiveChildId] = useState(null); 
      
      const [messages, setMessages] = useState(() => {
        try { const saved = localStorage.getItem('dotdash_messages'); return saved ? JSON.parse(saved) : []; } catch (e) { return []; }
      });
      const [monitorMessages, setMonitorMessages] = useState(() => {
        try { const saved = localStorage.getItem('dotdash_monitor'); return saved ? JSON.parse(saved) : []; } catch (e) { return []; }
      });
      // Pending timer-points approval requests from children's devices
      const [pendingApprovals, setPendingApprovals] = useState([]);

      // Strangers who have messaged a child and are waiting on a parent's answer.
      // Not persisted: like the battery flag these mirror retained broker topics
      // the device owns, and the broker replays them on every subscribe.
      const [pendingFriendReqs, setPendingFriendReqs] = useState([]);

      // Which messages a parent has actually SEEN, as childLabel -> highest
      // message id read. Kept in Firestore rather than only locally so the
      // bridge can put a correct number on the app icon when the app is shut --
      // a badge that only updates while the app is open is wrong exactly when
      // someone looks at it.
      //
      // One small document per parent, written only when the value changes.
      const [readState, setReadState] = useState(() => {
        try { return JSON.parse(localStorage.getItem('dotdash_read') || '{}'); } catch (e) { return {}; }
      });

      // Devices reporting a flat battery, keyed by device id.
      // Deliberately NOT persisted to localStorage, unlike messages above: this
      // mirrors a RETAINED broker topic that the device sets and clears itself
      // (dismissing the card in the Log clears it too),
      // and the broker replays it on every subscribe. Caching it locally would
      // only create a window where the app shows a warning for a device that was
      // plugged in hours ago. Let it come from the device, every time.
      const [lowBattery, setLowBattery] = useState({});

      // What each device says it ACTUALLY has stored, keyed by device id. The
      // device reports SSIDs only; passwords never leave it. Without this the
      // network joined through the captive portal at setup -- usually the
      // family's own home wifi -- would never appear in the app's list, which
      // is precisely where someone would go looking for it.
      const [deviceWifi, setDeviceWifi] = useState({});
      // What each device REPORTS its arcade switch to be, keyed by device id.
      // Separate from the parent's choice in Firestore on purpose: the gap
      // between the two is how the app knows a change has not landed yet.
      const [deviceArcade, setDeviceArcade] = useState({});
      // What each device says its point total is. Kept on the device record too,
      // so a replacement can be given them back even when the old device is dead.
      const [devicePoints, setDevicePoints] = useState({});
      // Per device: { free, late } -- the arcade limits its owner has lifted.
      const [deviceArcadeRules, setDeviceArcadeRules] = useState({});
      // Find My. `deviceSeen` is {at, next} in epoch SECONDS as the device reports
      // them: when it last checked in, and when it expects to next. Only the
      // device can know the second one -- the poll schedule backs off from 1 to 15
      // minutes and stops entirely overnight, and none of that is visible here.
      const [deviceSeen, setDeviceSeen] = useState({});
      const [deviceFinding, setDeviceFinding] = useState({});
      const [findAsked, setFindAsked] = useState({});    // we published, device has yet to confirm
      // Same idea for the morse typewriter ("Dot Dash Mode" in Settings).
      const [deviceTypewriter, setDeviceTypewriter] = useState({});
      // What each device reports it is running: { version, line, build }.
      const [deviceFirmware, setDeviceFirmware] = useState({});
      const [deviceContacts, setDeviceContacts] = useState({});
      
      const isAppActiveRef = useRef(true); 
      
      const parentProfileRef = useRef(parentProfile);
      useEffect(() => { parentProfileRef.current = parentProfile; }, [parentProfile]);
      const devicesRef = useRef(devices);
      useEffect(() => { devicesRef.current = devices; }, [devices]);
      // Read inside the MQTT handler to decide whether an alert is NEW, so the
      // notification fires once per flat battery rather than on every redelivery
      // of the retained message (each reconnect replays it).
      const lowBatteryRef = useRef(lowBattery);
      useEffect(() => { lowBatteryRef.current = lowBattery; }, [lowBattery]);

      // 1. Firebase Auth Listener
      useEffect(() => {
        const initAuth = async () => {
          if (isCanvas && !auth.currentUser) {
            try {
              if (typeof __initial_auth_token !== 'undefined' && __initial_auth_token) {
                await signInWithCustomToken(auth, __initial_auth_token);
              } else {
                await signInAnonymously(auth);
              }
            } catch (e) { console.error("Canvas Auth Error:", e); }
          }
        };
        initAuth();

        const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
          if (currentUser) {
            setUser(currentUser);
            // A profile that could not be LOADED is not a profile that does not
            // exist. Treating a failed read as "no profile" launched the new-user
            // wizard on an established account whenever the read failed offline
            // -- which in-app Wi-Fi setup reliably causes, since the phone sits on
            // the device's internet-less network and iOS may reload the web view
            // meanwhile. Sam hit it from the "WiFi Disconnected?" flow.
            //
            // So: the last profile seen on this phone stands in while offline,
            // "unresolved" marks the case where there is none, and the read is
            // retried until it answers.
            const uid = currentUser.uid;
            const cacheKey = `dotdash_profile_${uid}`;
            const profileRef = doc(db, 'artifacts', appId, 'users', uid, 'profile', 'parent');
            const loadProfile = async () => {
              try {
                const profileSnap = await getDoc(profileRef);
                const p = profileSnap.exists() ? profileSnap.data() : { virtualId: null };
                setParentProfile(p);
                try { localStorage.setItem(cacheKey, JSON.stringify(p)); } catch (e) {}
                return true;
              } catch (err) {
                console.error("Profile Fetch Error:", err);
                let cached = null;
                try { cached = JSON.parse(localStorage.getItem(cacheKey) || 'null'); } catch (e) {}
                setParentProfile(prev => (prev && prev.virtualId) ? prev
                  : (cached && cached.virtualId) ? cached
                  : { virtualId: null, unresolved: true });
                return false;
              }
            };
            if (!(await loadProfile())) {
              (async () => {
                while (auth.currentUser && auth.currentUser.uid === uid) {
                  await new Promise((r) => setTimeout(r, 5000));
                  if (await loadProfile()) break;
                }
              })();
            }
          } else {
            // Here rather than wherever `user` is null: it is null for a moment on
            // every launch too, before the saved session is restored.
            forgetBrokerLogins();
            setUser(null);
            setParentProfile(null);
            setDevices([]);
          }
          setLoading(false);
        });
        return () => unsubscribe();
      }, []);

      // 2. Firestore Devices Listener
      useEffect(() => {
        if (!user) {
            setDevicesLoaded(false);
            setDevicesConfirmed(false);
            return;
        }
        
        const devicesRef = collection(db, 'artifacts', appId, 'users', user.uid, 'devices');
        // includeMetadataChanges: a list first read from cache is re-announced when
        // the server confirms it, even if nothing in it changed.
        const unsubscribe = onSnapshot(devicesRef, { includeMetadataChanges: true }, (snapshot) => {
          if (!snapshot.metadata.fromCache) setDevicesConfirmed(true);
          const loadedDevices = [];
          snapshot.forEach((doc) => {
            loadedDevices.push({ id: doc.id, ...doc.data() });
          });
          setDevices(loadedDevices);
          
          setActiveChildId(currentId => {
             if (loadedDevices.length > 0 && !loadedDevices.find(d => d.id === currentId)) {
                return loadedDevices[0].id;
             }
             return currentId;
          });
          
          setDevicesLoaded(true);
        }, (error) => {
          console.error("Firestore Listen Error:", error);
          setDevicesLoaded(true);
        });
        
        return () => unsubscribe();
      }, [user]); 

      // State Persistence
      useEffect(() => { localStorage.setItem('dotdash_messages', JSON.stringify(messages)); }, [messages]);
      useEffect(() => { localStorage.setItem('dotdash_monitor', JSON.stringify(monitorMessages)); }, [monitorMessages]);
      
      useEffect(() => {
        if (!('serviceWorker' in navigator)) return;
        const onSwMessage = (e) => {
          if (e.data && e.data.type === 'dotdash:navigate' && e.data.tab) {
            setActiveTab(e.data.tab);
            if (e.data.who) selectDeviceFor(e.data.who);
          }
        };
        navigator.serviceWorker.addEventListener('message', onSwMessage);
        // Also covers the case where iOS resumes the app on a new hash rather
        // than reloading it.
        const onHash = () => {
          const { tab, who } = parseHash();
          setActiveTab(tab);
          if (who) selectDeviceFor(who);
        };
        window.addEventListener('hashchange', onHash);
        return () => {
          navigator.serviceWorker.removeEventListener('message', onSwMessage);
          window.removeEventListener('hashchange', onHash);
        };
      }, []);

      // Notification permission is NOT requested here. Asking on launch put a
      // system prompt in front of someone who had not yet seen what the app is,
      // before they had even signed in -- pushy, and the first thing an App
      // Review reviewer met. It is asked for once, from the Notifications
      // toggle in Settings, where someone has just said they want them.
      useEffect(() => {
        const handleVisibilityChange = () => { isAppActiveRef.current = document.visibilityState === 'visible'; };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
      }, []);

      // 3. Global MQTT Connection
      useEffect(() => {
        if (!user) {
           if (mqttClient && typeof mqttClient.end === 'function') {
               mqttClient.end();
               setMqttClient(null);
           }
           return;
        }

        let client = null;
        let cancelled = false;

        let isCanvasBlocked = false;
        try { const testWs = new WebSocket(BROKER_PROBE_URL); testWs.close(); } 
        catch (err) { isCanvasBlocked = true; }

        if (isCanvasBlocked) {
          client = {
            handlers: {},
            connected: false,
            on(event, handler) { if (!this.handlers[event]) this.handlers[event] = []; this.handlers[event].push(handler); },
            emit(event, ...args) { if (this.handlers[event]) this.handlers[event].forEach(h => h(...args)); },
            subscribe() {}, publish() {}, unsubscribe() {}, removeListener() {}, end() {}
          };
          setMqttClient(client);
          setTimeout(() => { client.connected = true; client.emit('connect'); }, 800);
        }

        const onMessage = async (topic, message) => {
          const payload = message.toString();

          // ---- Low battery ----
          // Handled AHEAD of the empty-payload guard below, because clearing the
          // alert IS an empty retained payload -- that is the device saying "back
          // on charge". Dropping it as a blank message would leave the warning
          // stuck up until the parent reloaded the app.
          const tParts = topic.split('/');
          if (tParts[1] === 'monitor' && tParts[3] === 'battery') {
            const battHash = tParts[2];
            let battChildId = null;
            for (const d of devicesRef.current) {
              const h = d.hashedId || await hashId(d.identity.name + d.identity.pin);
              if (h === battHash) { battChildId = d.id; break; }
            }
            if (!battChildId) return;

            if (payload.split(',')[0] === 'LOWBATT') {
              const mv = parseInt(payload.split(',')[1]) || 0;
              // Notify only on the transition, not on every retained redelivery.
              if (!lowBatteryRef.current[battChildId]) {
                {
                  const dv = devicesRef.current.find(x => x.id === battChildId);
                  const label = dv ? displayName(`${dv.identity.name}${dv.identity.pin}`) : 'A device';
                  notify('🔋 Low battery', `${label} needs charging.`);
                }
              }
              setLowBattery(prev => ({ ...prev, [battChildId]: { mv, at: Date.now() } }));
            } else {
              // Empty payload, or anything we don't recognise: the device is no
              // longer asking for a charge. Clear it.
              setLowBattery(prev => {
                if (!prev[battChildId]) return prev;
                const next = { ...prev };
                delete next[battChildId];
                return next;
              });
            }
            return; // do NOT fall through to the auto-clear: the device owns this slot
          }

          // ---- Walkie capability marker ----
          // Retained "1" = walkie hardware; empty/absent = none. Ahead of the
          // empty-payload guard because an empty payload is a meaningful "no".
          if (tParts[1] === 'score' && tParts[2] === 'voice') {
            for (const d of devicesRef.current) {
              const h = d.hashedId || await hashId(d.identity.name + d.identity.pin);
              if (h === tParts[3]) { setDeviceVoice(prev => ({ ...prev, [d.id]: payload === '1' })); break; }
            }
            return;
          }

          if (!payload) return;

          const currentProfile = parentProfileRef.current;
          const currentDevices = devicesRef.current;
          const parentId = currentProfile?.virtualId || 'PENDING';
          const hashedParent = await hashId(parentId);
          
          const childHashMap = {};
          const inboxTopics = {};
          const monitorTopics = {};
          
          for (const d of currentDevices) {
            const hash = d.hashedId || await hashId(d.identity.name + d.identity.pin);
            childHashMap[hash] = d.id;
            inboxTopics[`doorbell/msg/${hash}`] = d.id;
            monitorTopics[`doorbell/monitor/${hash}`] = d.id;
          }

          // Walkie call signalling (VOICE_REQ/ACC/BUSY/END) shares the message
          // topics. Never an inbox item, a record or a count: replies on OUR topic
          // drive the call state, everything else (including the echo of our own
          // VOICE_REQ/VOICE_END on the device's topic) is dropped.
          if (topic.startsWith('doorbell/msg/') && isVoicePayload(payload)) {
            if (topic.startsWith(`doorbell/msg/${hashedParent}`)) walkieCall.handleSignal(payload);
            return;
          }

          if (topic.startsWith('doorbell/presence/')) {
             const incomingHash = topic.split('/').pop();
             const cId = childHashMap[incomingHash];
             if (cId) setChildOnlineStatus(prev => ({...prev, [cId]: payload === "ONLINE"}));
             return;
          }

          const topicParts = topic.split('/');
          const baseTopic = topicParts.slice(0, 3).join('/');
          let msgId = Date.now();
          if (topicParts.length > 3) msgId = parseInt(topicParts[3]);
          // Devices that haven't taken the epoch-timestamp update yet put millis()
          // here -- uptime, not wall clock. It renders as a 1970 time, and being
          // ~1e6 against our ~1e12 epoch ids it sorts every device message ahead
          // of every parent message. The two ranges never overlap (millis() rolls
          // over at 4.3e9), so anything below a plausible epoch is uptime: fall
          // back to arrival time rather than trusting it.
          if (isNaN(msgId) || msgId < 1600000000000) msgId = Date.now();
          
          if (baseTopic === `doorbell/msg/${hashedParent}`) {
            // ORDER MATTERS. The retained copy on the broker is the ONLY copy
            // until this client saves it, so it is released last. Clearing first
            // meant a message could vanish for good: iOS suspends this app within
            // seconds of it connecting, and anything suspended between the clear
            // and the save was gone from the broker and never written anywhere.
            // FIRST and LAST comma, not every comma: the message sits in the
            // middle and can contain one now that the device's alphabet has
            // punctuation. Splitting naively cut the message short and then
            // read the remainder of it as the sender's name. The bridge parses
            // the same payload the same way, so both copies of a message agree.
            const firstComma = payload.indexOf(',');
            const lastComma = payload.lastIndexOf(',');
            if (isGameTraffic(payload.slice(0, firstComma))) {
              // Nothing to save, so releasing it cannot lose anything; left on
              // the broker it would be redelivered on every reconnect forever.
              if (!isCanvasBlocked) client.publish(topic, "", { retain: true });
              return;
            }
            let stored = false;
            if (firstComma > 0 && lastComma > firstComma) {
              const parts = [
                payload.slice(0, firstComma),
                payload.slice(firstComma + 1, lastComma),
                payload.slice(lastComma + 1),
              ];
              const newMsg = {
                id: msgId, ts: msgId, type: parts[0], text: parts[1], sender: parts[2], target: parentId, isMe: false,
                timestamp: new Date(msgId).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
              };
              setMessages(prev => {
                if (prev.some(m => m.id === msgId)) return prev;
                const next = [...prev, newMsg];
                // Written here rather than left to the effect that mirrors
                // `messages`, because that effect runs a tick later -- which is
                // exactly the gap a suspension falls into.
                try { localStorage.setItem('dotdash_messages', JSON.stringify(next)); } catch (e) {}
                return next;
              });
              stored = true;
            }
            // A payload we could not parse is left on the broker deliberately:
            // better a message that reappears than one silently destroyed.
            if (stored && !isCanvasBlocked) client.publish(topic, "", { retain: true });
            return;
          }

          if (inboxTopics[baseTopic]) {
            const targetChildMac = inboxTopics[baseTopic];
            const parts = payload.split(',');
            if (isGameTraffic(parts[0])) return;   // device-owned slot, not shown
            if (parts.length >= 3 && parts[2] !== parentId) {
                const newMonMsg = {
                  id: msgId, ts: msgId, type: parts[0], text: parts[1], direction: 'in', childMac: targetChildMac, otherParty: parts[2],
                  timestamp: new Date(msgId).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                };
                setMonitorMessages(prev => {
                  if (prev.some(m => m.id === msgId)) return prev;
                  return [...prev, newMonMsg];
                });
            }
            return;
          }

          if (monitorTopics[baseTopic]) {
            const sourceChildMac = monitorTopics[baseTopic];

            // The device reporting its firmware: FW,<version>,<line>,<build date time>.
            if (topicParts[3] === 'fw') {
              const [tag, version, line, ...rest] = payload.split(',');
              if (tag === 'FW') setDeviceFirmware(prev => ({ ...prev, [sourceChildMac]: { version, line, build: rest.join(',') } }));
              return; // retained and device-owned; do not auto-clear
            }

            // The device reporting how many contacts it holds: CONTACTS,<n>.
            if (topicParts[3] === 'contacts') {
              const [tag, n] = payload.split(',');
              const v = parseInt(n, 10);
              if (tag === 'CONTACTS' && v > 0) setDeviceContacts(prev => ({ ...prev, [sourceChildMac]: v }));
              return; // retained and device-owned; do not auto-clear
            }

            // The device reporting its morse typewriter -- the receipt for SET_TYPEWRITER.
            if (topicParts[3] === 'typewriter') {
              const [tag, val] = payload.split(',');
              if (tag === 'TYPEWRITER') setDeviceTypewriter(prev => ({ ...prev, [sourceChildMac]: val === '1' }));
              return; // retained and device-owned; do not auto-clear
            }

            // The device reporting the child's points.
            if (topicParts[3] === 'points') {
              const [tag, val] = payload.split(',');
              const n = parseInt(val, 10);
              if (tag === 'PTS' && Number.isFinite(n)) {
                setDevicePoints(prev => (prev[sourceChildMac] === n ? prev : { ...prev, [sourceChildMac]: n }));
                // Written down so the total outlives the hardware. Only on a
                // change, so a device reporting the same figure on every connect
                // costs nothing.
                const dev = currentDevices.find(d => d.id === sourceChildMac);
                if (dev && dev.points !== n) {
                  updateDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'devices', sourceChildMac),
                    { points: n, pointsAt: Date.now() }).catch(() => {});
                }
              }
              return; // retained and device-owned; do not auto-clear
            }

            // When it last checked in and when it is next due: SEEN,<at>,<next>.
            if (topicParts[3] === 'seen') {
              // "SEEN,<at>|<next>" -- pipe-joined on purpose. Three comma-fields
              // here would look like a message copy to an app older than Find My,
              // which files those and clears the retained slot behind it.
              const [tag, rest] = payload.split(',');
              const [at, next] = String(rest || '').split('|');
              if (tag === 'SEEN') {
                setDeviceSeen(prev => ({ ...prev, [sourceChildMac]: { at: Number(at), next: Number(next) } }));
              }
              return; // retained and device-owned; do not auto-clear
            }

            // Ringing, or stopped: FIND,1 / FIND,0.
            if (topicParts[3] === 'find') {
              const [tag, on] = payload.split(',');
              if (tag === 'FIND') {
                const ringing = on === '1';
                setDeviceFinding(prev => ({ ...prev, [sourceChildMac]: ringing }));
                // It answered, so stop saying "waiting".
                setFindAsked(prev => (prev[sourceChildMac] ? { ...prev, [sourceChildMac]: false } : prev));
              }
              return; // retained and device-owned; do not auto-clear
            }

            // The device reporting which arcade limits are lifted: RULES,<free>,<late>.
            if (topicParts[3] === 'arcaderules') {
              const [tag, free, late] = payload.split(',');
              if (tag === 'RULES') {
                setDeviceArcadeRules(prev => ({ ...prev, [sourceChildMac]: { free: free === '1', late: late === '1' } }));
              }
              return; // retained and device-owned; do not auto-clear
            }

            // The device reporting its arcade switch -- the receipt for SET_ARCADE.
            if (topicParts[3] === 'arcade') {
              const [tag, val] = payload.split(',');
              if (tag === 'ARCADE') setDeviceArcade(prev => ({ ...prev, [sourceChildMac]: val === '1' }));
              return; // retained and device-owned; do not auto-clear
            }

            // The device reporting the network list it actually holds.
            if (topicParts[3] === 'wifi') {
              const fields = payload.split(String.fromCharCode(0x1f));
              if (fields[0] === 'WIFI') {
                const ssids = fields.slice(1).filter(Boolean);
                setDeviceWifi(prev => ({ ...prev, [sourceChildMac]: ssids }));
              }
              return; // retained and device-owned; do not auto-clear
            }

            // A stranger messaged this child. The device shows its own NEW REQ
            // card, but only a parent can actually add a friend -- so the same
            // event surfaces here, where it can be answered. Retained until
            // answered, like the timer request below.
            if (topicParts[3] === 'friendreq') {
              const parts = payload.split(',');
              if (parts[0] === 'FRIENDREQ' && parts.length >= 2) {
                const strangerId = parts[1];
                const nearby = parts[2] === 'NEARBY';
                const dev = currentDevices.find(d => d.id === sourceChildMac);
                const childLabel = dev ? `${dev.identity.name}${dev.identity.pin}` : 'A Dot Dash';
                setPendingFriendReqs(prev => {
                  if (prev.some(r => r.childMac === sourceChildMac && r.strangerId === strangerId)) return prev;
                  return [...prev, { strangerId, childMac: sourceChildMac, childHash: topicParts[2], childLabel, topic, nearby }];
                });
                if (nearby) notify('👋 Met in person', `${displayName(childLabel)} paired with ${displayName(strangerId)} in person. Add them to Friends?`);
                else notify('👋 New contact request', `${displayName(strangerId)} messaged ${displayName(childLabel)}. Add them to Friends?`);
              }
              return; // do NOT auto-clear; cleared when the parent answers
            }

            // Timer-points approval request. Keep it retained until the parent
            // acts, so a closed/reopened app still sees a pending request.
            if (topicParts[3] === 'timerreq') {
              const parts = payload.split(',');
              if (parts[0] === 'TIMERREQ' && parts.length >= 4) {
                const reqId = parts[3];
                const minutes = parseInt(parts[1]) || 0;
                const points = parseInt(parts[2]) || 0;
                const childHash = topicParts[2];
                const dev = currentDevices.find(d => d.id === sourceChildMac);
                const childLabel = dev ? `${dev.identity.name}${dev.identity.pin}` : 'A Dot Dash';
                setPendingApprovals(prev => {
                  if (prev.some(p => p.reqId === reqId)) return prev;
                  return [...prev, { reqId, minutes, points, childMac: sourceChildMac, childHash, childLabel, topic }];
                });
                notify('⏱️ Timer completed', `${displayName(childLabel)} finished a ${minutes}-minute timer — approve ${points} point${points > 1 ? 's' : ''}?`);
              }
              return; // do NOT auto-clear; cleared when the parent approves/denies
            }

            const parts = payload.split(',');
            if (isGameTraffic(parts[0])) {
              if (!isCanvasBlocked) client.publish(topic, "", { retain: true });
              return;
            }
            if (parts.length >= 3) {
              let targetFriend = "A friend";
              if (parts.length > 3) {
                 const targetData = parts[3];
                 if (targetData.length === 64) {
                     for (const d of currentDevices) {
                         if (d.friends) {
                             for (const f of d.friends) {
                                 if (await hashId(f) === targetData) { targetFriend = f; break; }
                             }
                         }
                         if (targetFriend !== "A friend") break;
                     }
                 } else { targetFriend = targetData; }
              }

              const newMonMsg = {
                id: msgId, ts: msgId, type: parts[0], text: parts[1], direction: 'out', childMac: sourceChildMac, otherParty: targetFriend,
                timestamp: new Date(msgId).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
              };
              setMonitorMessages(prev => {
                if (prev.some(m => m.id === msgId)) return prev;
                const next = [...prev, newMonMsg];
                try { localStorage.setItem('dotdash_monitor', JSON.stringify(next)); } catch (e) {}
                return next;
              });
              // Released only now, for the same reason as the parent path above.
              if (!isCanvasBlocked) client.publish(topic, "", { retain: true });
            }
          }
        };

        // This parent's own broker login (see ensureBrokerAccess): the one saved on
        // this phone if there is one, so connecting never waits on the login
        // service; otherwise fetched now. There is no shared fallback any more.
        //
        // The login service is asked every time regardless, in the background:
        // that call is what brings the broker's rules for this parent up to date
        // with the database, and it replaces a saved login that has gone stale.
        const connectBroker = async () => {
          brokerAccess.lastAsked = '';
          const refresh = fetchBrokerLogin(user);
          brokerAccess.inFlight = refresh;
          refresh.catch(() => {}).finally(() => { if (brokerAccess.inFlight === refresh) brokerAccess.inFlight = null; });

          let login = savedBrokerLogin(user.uid);
          if (!login) {
            try { login = await refresh; }
            catch (e) { console.warn('[mqtt] personal broker login unavailable, retrying in 15s:', e.message); }
          }
          if (cancelled) return;
          if (!login) { setTimeout(() => { if (!cancelled) connectBroker(); }, 15000); return; }
          brokerAccess.personal = true;
          const target = login;
          client = mqtt.connect(target.url, {
            username: target.username,
            password: target.password,
            clientId: 'web_' + Math.random().toString(16).substr(2, 8),
          });
          client.on('message', onMessage);
          // A personal login the broker no longer accepts (the server's daily
          // clean-up removes logins of accounts with nothing paired) is asked for
          // again -- at most once a minute -- and the next automatic reconnect
          // uses it.
          let lastRenew = 0;
          client.on('error', async (err) => {
            if (!brokerAccess.personal || !/not authori[sz]ed|bad user ?name or password/i.test(err?.message || '')) return;
            if (Date.now() - lastRenew < 60000) return;
            lastRenew = Date.now();
            try {
              const renewed = await fetchBrokerLogin(user);
              client.options.password = renewed.password;
            } catch (e) {}
          });
          // A saved login the service has since replaced: use the new password
          // from the next reconnect on.
          if (login) {
            refresh.then((fresh) => {
              if (cancelled || !client || fresh.password === client.options.password) return;
              client.options.password = fresh.password;
              if (!client.connected) client.reconnect();
            }).catch(() => {});
          }
          setMqttClient(client);
        };

        if (isCanvasBlocked) client.on('message', onMessage);
        else connectBroker();

        return () => { cancelled = true; if (client && typeof client.end === 'function') client.end(); };
      }, [user]); 

      // 4. Dynamic Subscriptions
      useEffect(() => {
        if (!mqttClient) return;

        const updateSubscriptions = async () => {
           // The broker's rules for this parent follow the device list: a newly
           // paired device is added, an unlinked one taken away.
           const parentHash = parentProfile?.virtualId && parentProfile.virtualId !== 'PENDING'
             ? await hashId(parentProfile.virtualId) : null;
           const deviceHashes = await Promise.all(devices.map(d => d.hashedId || hashId(d.identity.name + d.identity.pin)));
           // Only once the profile has loaded: before that the lists are merely
           // empty, and asking would be a wasted request. (The server decides from
           // the database either way -- the app cannot widen or narrow it.)
           // Shrinking is only asked for while some devices remain: an empty list
           // is usually one still loading. Unlinking the LAST device is left to
           // the server (a re-paired child is taken off this account the moment
           // the new family signs in, and the daily reconcile does the rest).
           if (parentProfile) await ensureBrokerAccess(user, [parentHash, ...deviceHashes], { exact: deviceHashes.length > 0 });

           if (parentHash) {
               mqttClient.subscribe(`doorbell/msg/${parentHash}`, { qos: 1 });
               mqttClient.subscribe(`doorbell/msg/${parentHash}/#`, { qos: 1 });
               // Tells walkies this app can receive voice notes (not calls). Refused
               // silently on the legacy shared login, which is fine.
               try { mqttClient.publish(`doorbell/score/vnote/${parentHash}`, '1', { qos: 1, retain: true }); } catch (e) {}
           }
           for (const hash of deviceHashes) {
               mqttClient.subscribe(`doorbell/presence/${hash}`);
               // Refused by the broker until the voice ACL is deployed: the UI then just stays hidden.
               mqttClient.subscribe(`doorbell/score/voice/${hash}`);
               mqttClient.subscribe(`doorbell/msg/${hash}/#`, { qos: 1 });
               mqttClient.subscribe(`doorbell/monitor/${hash}/#`, { qos: 1 });
           }
        };

        if (mqttClient.connected) {
            updateSubscriptions();
        } else {
            mqttClient.on('connect', updateSubscriptions);
        }

        return () => {
            if (mqttClient && typeof mqttClient.removeListener === 'function') {
                mqttClient.removeListener('connect', updateSubscriptions);
            }
        }
      }, [mqttClient, devices, parentProfile]);


      // A notification names WHO it is about: a sender's NAME+PIN for a chat, or
      // a device hash for a monitor alert. Both resolve to the same device here,
      // because both tabs select by device id.
      //
      // Declared with the other hooks, ABOVE the early returns below. Putting the
      // effect after them broke the Rules of Hooks -- on any render that took an
      // early return the hook was skipped, the hook count changed, and React
      // unmounted the whole tree to a blank screen.
      const selectDeviceFor = (who) => {
        if (!who) return;
        const match = devicesRef.current.find((d) => {
          const label = `${d.identity?.name || ''}${d.identity?.pin || ''}`;
          return label === who || d.hashedId === who;
        });
        if (match) setActiveChildId(match.id);
      };

      // Cold start: devices load asynchronously, so the hash cannot be applied
      // until they exist. Runs once they do, then clears the hash so a later
      // reload does not keep yanking the parent back to an old notification.
      useEffect(() => {
        if (!devices.length) return;
        const { who } = parseHash();
        if (!who) return;
        selectDeviceFor(who);
        try { window.history.replaceState(null, '', window.location.pathname); } catch (e) {}
      }, [devices]);

      // Inbound messages come from FIRESTORE, not only from MQTT.
      //
      // The retained MQTT message is a single copy that the first client to read
      // it consumes. If this app happened to be the one that took it and was
      // then suspended -- which iOS does within seconds -- the message was gone
      // from the broker and stored nowhere. The bridge, which never sleeps, now
      // records every message to this parent, and this listener is what makes it
      // show up reliably and on every one of their devices.
      //
      // The MQTT path stays for immediacy while the app is open. Both merge by
      // id, so the overlap is harmless.
      useEffect(() => {
        if (!user) return;
        // BOUNDED, and this matters more than it looks. onSnapshot reads every
        // document in the collection on first attach, so an unbounded query
        // costs one read per message EVER STORED, on every app open. At 25
        // devices that crosses the free tier's 50k reads/day once each parent
        // has ~200 messages of history -- from history accumulating, not from
        // more devices. With a limit, an app open costs at most MESSAGE_PAGE
        // reads no matter how long the product has been running.
        const ref = query(
          collection(db, 'artifacts', appId, 'users', user.uid, 'messages'),
          orderBy('id', 'desc'),
          limit(MESSAGE_PAGE)
        );
        const unsub = onSnapshot(ref, (snap) => {
          const incoming = snap.docs.map((d) => {
            const m = d.data();
            return {
              id: m.id || Number(d.id),
              ts: m.id || Number(d.id),
              type: m.type,
              text: m.text,
              sender: m.sender,
              target: null,
              isMe: false,
              timestamp: new Date(m.id || Number(d.id)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            };
          });
          if (!incoming.length) return;
          setMessages((prev) => {
            const seen = new Set(prev.map((m) => m.id));
            const add = incoming.filter((m) => !seen.has(m.id));
            if (!add.length) return prev;
            const next = [...prev, ...add].sort((a, b) => a.id - b.id);
            try { localStorage.setItem('dotdash_messages', JSON.stringify(next)); } catch (e) {}
            return next;
          });
        }, (e) => console.error('message sync failed', e));
        return () => unsub();
      }, [user]);

      // The Monitor feed, from the database rather than from whoever happened to
      // catch the live copy. Each entry used to live only in the local storage of
      // the one client that read it -- the app then deleted it from the broker --
      // so a second phone never saw it and a reinstall lost the history. The
      // bridge now writes every copy down; the live MQTT copy below still arrives
      // first and is merged by id.
      useEffect(() => {
        if (!user || !db) return;
        const ref = query(
          collection(db, 'artifacts', appId, 'users', user.uid, 'monitor'),
          orderBy('id', 'desc'),
          limit(MESSAGE_PAGE)
        );
        const unsub = onSnapshot(ref, (snap) => {
          const incoming = snap.docs.map((d) => {
            const m = d.data();
            const id = m.id || Number(d.id);
            return {
              id, ts: id, type: m.type, text: m.text, direction: m.direction,
              childMac: m.childMac, otherParty: m.otherParty,
              timestamp: new Date(id).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            };
          });
          if (!incoming.length) return;
          setMonitorMessages((prev) => {
            const seen = new Set(prev.map((m) => m.id));
            const add = incoming.filter((m) => !seen.has(m.id));
            if (!add.length) return prev;
            return [...prev, ...add].sort((a, b) => a.id - b.id);
          });
        }, (e) => console.error('monitor sync failed', e));
        return () => unsub();
      }, [user]);

      // Notification taps on NATIVE arrive through the Firebase plugin, not a
      // service worker -- the iOS app is a Capacitor WebView and has no SW at
      // all, which is why deep linking worked on the Home Screen PWA and did
      // nothing in the app. Same destination data either way: the bridge puts
      // tab and who in the message's data payload.
      useEffect(() => {
        if (!isNativeApp()) return;
        let remove;
        (async () => {
          try {
            const { FirebaseMessaging } = await import('@capacitor-firebase/messaging');
            const handle = await FirebaseMessaging.addListener('notificationActionPerformed', (event) => {
              const d = event?.notification?.data || {};
              if (d.tab) setActiveTab(d.tab);
              if (d.who) selectDeviceFor(d.who);
            });
            remove = () => handle.remove();
          } catch (e) {}
        })();
        return () => { try { remove && remove(); } catch (e) {} };
      }, []);

      // Pull read state down once signed in, so a second device does not show
      // badges for messages already read on the first.
      useEffect(() => {
        if (!user) return;
        let alive = true;
        getDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'state', 'read'))
          .then((snap) => {
            if (!alive || !snap.exists()) return;
            const remote = snap.data().lastRead || {};
            setReadState((local) => {
              // Merge on the HIGHER id per child: whichever device read further
              // wins, and neither can un-read the other's progress.
              const merged = { ...local };
              for (const [k, v] of Object.entries(remote)) {
                if (!merged[k] || v > merged[k]) merged[k] = v;
              }
              try { localStorage.setItem('dotdash_read', JSON.stringify(merged)); } catch (e) {}
              return merged;
            });
          })
          .catch(() => {});
        return () => { alive = false; };
      }, [user]);

      // Unread per child, and the totals the badges use.
      const unreadByChild = React.useMemo(() => {
        const out = {};
        for (const m of messages) {
          if (m.isMe || !m.sender || isGameTraffic(m.type)) continue;
          const seen = readState[m.sender] || 0;
          if (m.id > seen) out[m.sender] = (out[m.sender] || 0) + 1;
        }
        return out;
      }, [messages, readState]);

      const totalUnreadChats = Object.values(unreadByChild).reduce((a, b) => a + b, 0);
      const monitorCount = pendingApprovals.length + pendingFriendReqs.length +
        Object.keys(lowBattery).filter(id => devices.some(d => d.id === id)).length;

      // Opening a child's chat is what marks it read -- not receiving the
      // message, and not merely having the app open on another tab.
      useEffect(() => {
        if (activeTab !== 'chat' || !activeChildId || !user) return;
        const dev = devices.find(d => d.id === activeChildId);
        if (!dev) return;
        const label = `${dev.identity.name}${dev.identity.pin}`;
        const highest = messages.reduce((max, m) => (!m.isMe && m.sender === label && m.id > max ? m.id : max), 0);
        if (!highest || (readState[label] || 0) >= highest) return;

        const next = { ...readState, [label]: highest };
        setReadState(next);
        try { localStorage.setItem('dotdash_read', JSON.stringify(next)); } catch (e) {}
        setDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'state', 'read'),
               { lastRead: next, badge: 0, updatedAt: Date.now() }, { merge: true }).catch(() => {});
      }, [activeTab, activeChildId, messages, devices, user, readState]);

      // The iOS app icon number. Set from here whenever it changes; the bridge
      // keeps it moving while the app is closed.
      useEffect(() => {
        if (!isNativeApp() || !user) return;
        const total = totalUnreadChats + monitorCount;
        (async () => {
          try {
            // Gated on permission ALREADY being granted, because the badge
            // plugin requests authorization inside set() AND clear() -- so the
            // mount-time clear of an empty badge was itself putting a system
            // prompt in front of someone who had not signed in yet. checkPermissions
            // never prompts. A badge means nothing until notifications are on
            // anyway, so there is nothing to do in that case.
            const { FirebaseMessaging } = await import('@capacitor-firebase/messaging');
            const perm = await FirebaseMessaging.checkPermissions();
            if (perm.receive !== 'granted') return;
            const { Badge } = await import('@capawesome/capacitor-badge');
            if (total > 0) await Badge.set({ count: total });
            else await Badge.clear();
          } catch (e) {}
        })();
      }, [totalUnreadChats, monitorCount, user]);

      // Keep the stored badge in step with what the app is showing, so the
      // bridge increments from the right number rather than a stale one.
      useEffect(() => {
        if (!user) return;
        const total = totalUnreadChats + monitorCount;
        setDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'state', 'read'),
               { badge: total }, { merge: true }).catch(() => {});
      }, [totalUnreadChats, monitorCount, user]);

      // --- AUTO-LAUNCH WIZARD ---
      useEffect(() => {
        // Only on what the SERVER has confirmed: a profile that exists without a
        // parent ID, or a device list the server returned empty. And never while
        // in-app Wi-Fi setup is running, when the phone is expected to be offline.
        const needsParentId = parentProfile && !parentProfile.unresolved && !parentProfile.virtualId;
        const noDevices = devicesLoaded && devicesConfirmed && devices.length === 0;
        if (!loading && user && (needsParentId || noDevices) && !isWizardActive && !wifiSetupRunning.active) {
           setIsWizardActive(true);
        }
      }, [loading, user, parentProfile, devices, devicesLoaded, devicesConfirmed, isWizardActive]);

      // Notifications on by default in the app: asked for once signed in and past
      // setup. Not during the wizard or in-app Wi-Fi setup -- an iOS dialog landing
      // mid-flow, while the phone sits on the device's own network, is the worst
      // possible moment. A parent who switches the toggle off is not asked again.
      useEffect(() => {
        if (loading || !user || isWizardActive || wifiSetupRunning.active) return;
        const t = setTimeout(() => { if (!wifiSetupRunning.active) ensureNativePush(user.uid); }, 1500);
        return () => clearTimeout(t);
      }, [loading, user, isWizardActive]);

      if (loading || (user && !devicesLoaded)) return <div className="flex h-screen items-center justify-center"><Mark grid={48} px={96} title="Loading" className="text-ink animate-pulse" /></div>;

      if (!user) return <AuthScreen onContactMode={onContactMode} ownerEntry={ownerEntry} />;

      if (isWizardActive) {
         return <OnboardingWizard 
                   user={user} 
                   parentProfile={parentProfile} 
                   setParentProfile={setParentProfile} 
                   mqttClient={mqttClient} 
                   appId={appId}
                   onComplete={() => setIsWizardActive(false)} 
                   onCancel={() => {
                       if (devices.length > 0 && parentProfile?.virtualId) {
                           setIsWizardActive(false); // Just cancel adding a 2nd device
                       } else {
                           signOut(auth); // First time setup trap: log out to return to login screen
                       }
                   }}
                />;
      }

      const activeDevice = devices.find(d => d.id === activeChildId);
      const activeChildLabel = activeDevice ? `${activeDevice.identity.name}${activeDevice.identity.pin}` : '';

      return (
        <div className="flex flex-col h-full w-full bg-ground text-ink font-body overflow-hidden">
          <div className="flex-1 flex flex-col px-4 overflow-hidden" style={{ paddingTop: 'max(env(safe-area-inset-top), 1rem)' }}>
            
            {activeTab === 'chat' && <ChatView unreadByChild={unreadByChild} mqttClient={mqttClient} messages={messages} setMessages={setMessages} parentProfile={parentProfile} devices={devices} activeChildId={activeChildId} setActiveChildId={setActiveChildId} childOnlineStatus={childOnlineStatus} activeChildLabel={activeChildLabel} user={user} deviceVoice={deviceVoice} />}
            {activeTab === 'monitor' && <MonitorView monitorMessages={monitorMessages} devices={devices} activeChildId={activeChildId} setActiveChildId={setActiveChildId} activeChildLabel={activeChildLabel} pendingApprovals={pendingApprovals} setPendingApprovals={setPendingApprovals} mqttClient={mqttClient} lowBattery={lowBattery} setLowBattery={setLowBattery} pendingFriendReqs={pendingFriendReqs} setPendingFriendReqs={setPendingFriendReqs} user={user} parentProfile={parentProfile} deviceContacts={deviceContacts} deviceFirmware={deviceFirmware} />}
            {activeTab === 'tutorials' && <div className="h-full overflow-y-auto pb-4"><TutorialsView /></div>}
            {activeTab === 'settings' && <div className="h-full overflow-y-auto pb-4">
               <SettingsView onContactMode={onContactMode} user={user} parentProfile={parentProfile} devices={devices} activeChildId={activeChildId} setActiveChildId={setActiveChildId} activeDevice={activeDevice} mqttClient={mqttClient} appId={appId} startAddDeviceFlow={() => setIsWizardActive(true)} childOnlineStatus={childOnlineStatus} deviceWifi={deviceWifi} deviceArcade={deviceArcade} deviceTypewriter={deviceTypewriter} deviceFirmware={deviceFirmware} deviceContacts={deviceContacts} devicePoints={devicePoints} deviceArcadeRules={deviceArcadeRules} deviceSeen={deviceSeen} deviceFinding={deviceFinding} setDeviceFinding={setDeviceFinding} findAsked={findAsked} setFindAsked={setFindAsked} />
            </div>}
          </div>

          {/* The tab bar is OPAQUE now. It was bg-[#f8f8f8]/90 with a
              backdrop-blur, and a Tailwind slash-opacity cannot be applied to
              a var() colour at all -- `bg-card/90` compiles to nothing. The
              choice was a --card-soft token for one element or no
              translucency; the contact surface's tab bar is already opaque
              --card with a hairline, so this matches it instead of inventing
              a token to keep an effect nobody asked for. */}
          <div className="shrink-0 w-full bg-card border-t border-rule pt-2 px-4 flex justify-between items-center" style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 16px)' }}>
            <TabButton icon={<MessageCircle className="w-6 h-6"/>} label="Chat" active={activeTab === 'chat'} onClick={() => setActiveTab('chat')} badge={totalUnreadChats} />
            {/* Count only alerts for devices still linked -- an unlinked device
                leaves a stale key behind, and a badge you cannot clear is worse
                than no badge. */}
            <TabButton icon={<Shield className="w-6 h-6"/>} label="Log" active={activeTab === 'monitor'} onClick={() => setActiveTab('monitor')} badge={monitorCount} />
            <TabButton icon={<BookOpen className="w-6 h-6"/>} label="Tutorials" active={activeTab === 'tutorials'} onClick={() => setActiveTab('tutorials')} />
            <TabButton icon={<SettingsIcon className="w-6 h-6"/>} label="Settings" active={activeTab === 'settings'} onClick={() => setActiveTab('settings')} />
          </div>
        </div>
      );
    }

    // ==============================================
    //                AUTHENTICATION
    // ==============================================
    // WELCOME comes first and asks which kind of person this is, because the
    // app serves two: someone with a Dot Dash (set up / sign in), and someone
    // who was only sent a link to chat with one -- who must not wander into
    // creating an account while they wait for it. ownerEntry skips WELCOME
    // when contact mode's "I have a Dot Dash" already answered the question.
    function AuthScreen({ onContactMode = null, ownerEntry = false }) {
      const [view, setView] = useState(ownerEntry ? 'LANDING' : 'WELCOME');
      const [email, setEmail] = useState('');
      const [password, setPassword] = useState('');
      const [error, setError] = useState('');
      const [isLoading, setIsLoading] = useState(false); 

      const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');
        setIsLoading(true);
        try {
          if (view === 'LOGIN') {
            await signInWithEmailAndPassword(auth, email, password);
          } else if (view === 'REGISTER') {
            await createUserWithEmailAndPassword(auth, email, password);
          } else if (view === 'FORGOT') {
            await sendPasswordResetEmail(auth, email);
            alert("Password reset email sent!");
            setView('LOGIN');
            setIsLoading(false);
          }
        } catch (err) { 
           setError(err.message); 
           setIsLoading(false);
        }
      };

      if (view === 'WELCOME') {
        const chatChoice = (
          <>
            <span className="block text-lg">Someone invited me to chat</span>
            <span className="block text-sm font-normal text-muted mt-1">I was sent a link, or I'm waiting for one. No account needed.</span>
          </>
        );
        const chatClass = "block w-full bg-card text-ink border border-rule font-bold py-5 px-5 rounded-control active:bg-sunken transition-colors text-left";
        return (
          <div className="flex flex-col items-center justify-center min-h-screen p-6 text-center space-y-8 pb-12">
            <Mark grid={48} px={96} className="text-ink mt-8" />
            <div>
              <h1 className="font-device text-[26px] text-ink">Welcome to Dot Dash</h1>
              <p className="text-muted mt-2">How will you use the app?</p>
            </div>
            <div className="w-full max-w-sm space-y-4">
              <button onClick={() => { rememberWebEntry(null); setView('LANDING'); }} className="w-full bg-accent text-accent-ink font-bold py-5 px-5 rounded-control active:opacity-90 transition-colors text-left">
                <span className="block text-lg">I have a Dot Dash</span>
                <span className="block text-sm font-normal text-accent-ink mt-1">Set it up, or sign in to manage it.</span>
              </button>
              {/* In the iOS app this is contact mode; on the web, the chat page. */}
              {onContactMode
                ? <button onClick={onContactMode} className={chatClass}>{chatChoice}</button>
                : <a href={CHAT_PAGE_URL} onClick={() => rememberWebEntry('chat')} className={chatClass}>{chatChoice}</a>}
            </div>
          </div>
        );
      }

      if (view === 'LANDING') {
        return (
          <div className="flex flex-col items-center justify-center min-h-screen p-6 text-center space-y-8 pb-12">
            {/* Came over from Connect ("I have a Dot Dash"): Back goes back there. */}
            <button onClick={() => (ownerEntry && onContactMode ? onContactMode() : setView('WELCOME'))} className="absolute top-12 left-4 p-2 text-muted font-bold flex items-center"><ArrowLeft className="w-5 h-5 mr-1"/> Back</button>
            <Mark grid={48} px={96} className="text-ink mt-8" />
            <h1 className="font-device text-[26px] text-ink">Dot Dash</h1>
            
            <div className="w-full max-w-sm space-y-4">
              <button onClick={() => setView('REGISTER')} className="w-full bg-accent text-accent-ink font-bold py-5 rounded-control active:opacity-90 transition-colors">
                Register
              </button>

              <button onClick={() => setView('LOGIN')} className="w-full bg-card text-accent border border-accent font-bold py-5 rounded-control active:bg-sunken transition-colors">
                Sign In
              </button>
            </div>

            {/* Kept well clear of the two things most people came here to do. */}
            <GetIosApp className="pt-4" />
          </div>
        );
      }

return (
        <div className="flex flex-col items-center justify-center min-h-screen p-6 text-center">
          <button onClick={() => setView('LANDING')} className="absolute top-12 left-4 p-2 text-muted font-bold flex items-center"><ArrowLeft className="w-5 h-5 mr-1"/> Back</button>
          
          {/* The mark, not a shield in a blue square. A padlock-adjacent glyph
              is the single fastest way to make a family product read as a
              child-monitoring one (brief section 4, item 4), and this was the
              first thing anyone saw on the sign-in screen. */}
          <Mark grid={48} px={96} className="text-ink mb-6 mt-12" />
          <h1 className="font-device text-[26px] mb-8">{view === 'LOGIN' ? 'Sign In' : view === 'REGISTER' ? 'Create Account' : 'Reset Password'}</h1>

          <form onSubmit={handleSubmit} className="w-full max-w-sm bg-card p-6 rounded-card border border-rule space-y-4">
            {error && <div className="text-danger text-sm bg-sunken p-3 rounded-control">{error}</div>}
            
            <input type="email" placeholder="Email Address" required
              className="w-full bg-sunken px-4 py-3 rounded-control outline-none border border-rule focus:border-accent"
              value={email} onChange={e => setEmail(e.target.value)} disabled={isLoading} />
            
            {view !== 'FORGOT' && (
              <input type="password" placeholder="Password" required
                className="w-full bg-sunken px-4 py-3 rounded-control outline-none border border-rule focus:border-accent"
                value={password} onChange={e => setPassword(e.target.value)} disabled={isLoading} />
            )}
            
            <button type="submit" disabled={isLoading} className="w-full bg-accent text-accent-ink font-bold py-4 rounded-control active:opacity-90 transition-colors mt-2 disabled:bg-rule disabled:text-muted disabled:shadow-none">
              {isLoading ? "Please wait..." : (view === 'LOGIN' ? "Sign In" : view === 'REGISTER' ? "Create Account" : "Send Reset Email")}
            </button>
          </form>

          {view === 'LOGIN' && (
            <button onClick={() => setView('FORGOT')} className="mt-6 text-accent font-medium active:text-accent">Forgot password?</button>
          )}
        </div>
      );
    }

    // ==============================================
    //           VIRTUAL ID / PROFILE SETUP
    // ==============================================
    function ProfileSetupScreen({ user, setParentProfile, appId }) {
      const [parentName, setParentName] = useState('');
      const [parentPin, setParentPin] = useState('');
      
      const handleSave = async () => {
        const pName = parentName.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        const pPin = parentPin.trim();
        if (pName.length < 2 || pPin.length !== 4 || isNaN(pPin)) return alert("Enter a valid name and a 4-digit birthday (MMDD).");
        const vid = pName + pPin;
        
        const profileRef = doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'parent');
        await setDoc(profileRef, {
          email: user.email || 'anonymous@canvas.local',
          virtualId: vid
        });
        setParentProfile({ virtualId: vid });
      };

      return (
        <div className="flex flex-col items-center justify-center min-h-screen p-6 text-center">
          <h1 className="font-device text-[26px] mb-4">Create Your ID</h1>
          <p className="text-muted mb-8 max-w-sm leading-relaxed">Your base call sign is what a Dot Dash shows when you message it (e.g. MOM0101, DAD99).</p>

          <div className="w-full max-w-sm bg-card p-6 rounded-card border border-rule space-y-4">
            <input type="text" placeholder="Dad, Mama or Your Name" required maxLength="10"
              className="w-full bg-sunken px-4 py-4 rounded-control outline-none font-device placeholder:normal-case uppercase text-lg border border-rule focus:border-accent"
              value={parentName} onChange={e => setParentName(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
            <input type="text" placeholder="Birthday (MMDD)" required maxLength="4"
              className="w-full bg-sunken px-4 py-4 rounded-control outline-none font-device placeholder:normal-case uppercase text-lg border border-rule focus:border-accent"
              value={parentPin} onChange={e => setParentPin(e.target.value.replace(/\D/g, ''))} />
            <button onClick={handleSave} className="w-full bg-accent text-accent-ink font-bold py-4 rounded-control active:opacity-90 transition-colors mt-2">
              Save and Continue
            </button>
          </div>
        </div>
      );
    }

    // ==============================================
    //           ONBOARDING & PAIRING WIZARD
    // ==============================================
    // ==============================================
    //        IN-APP DEVICE WI-FI SETUP (native only)
    // ==============================================
    // The iOS app joins the device's own setup network, drives the same portal
    // the device serves to a browser, then brings the phone back to its home
    // network and confirms the device came online. No trip to iOS Settings, and
    // no pairing code read off the screen.
    //
    // Native only, and deliberately so: no web page can join a Wi-Fi network,
    // and an https page may not call the portal's plain-http address. The web
    // app keeps the portal flow.
    const SETUP_SSID = 'Dot Dash Setup';

    // Set while DeviceWifiSetup is on screen. The phone is deliberately offline
    // for part of it, and nothing that reacts to looking offline -- the new-user
    // wizard above all -- should act on that.
    const wifiSetupRunning = { active: false };
    const PORTAL = 'http://192.168.4.1';

    // Must match the options the device's own portal offers (WebUI.h), because
    // the device stores whichever POSIX string it is sent. Each entry is
    // [POSIX string, label, standard offset in minutes east of UTC, phone time
    // zones that pick it]. A trailing slash matches a whole region.
    const DEVICE_TZ_OPTIONS = [
      ['EST5EDT,M3.2.0,M11.1.0', 'US Eastern Time', -300, ['America/New_York', 'America/Detroit', 'America/Toronto', 'America/Indiana/', 'America/Kentucky/', 'America/Nassau']],
      ['CST6CDT,M3.2.0,M11.1.0', 'US Central Time', -360, ['America/Chicago', 'America/Winnipeg', 'America/Menominee', 'America/North_Dakota/']],
      ['MST7MDT,M3.2.0,M11.1.0', 'US Mountain Time', -420, ['America/Denver', 'America/Boise', 'America/Edmonton']],
      ['MST7', 'US Arizona (no daylight saving)', -420, ['America/Phoenix', 'America/Hermosillo']],
      ['PST8PDT,M3.2.0,M11.1.0', 'US Pacific Time', -480, ['America/Los_Angeles', 'America/Vancouver', 'America/Tijuana']],
      ['AKST9AKDT,M3.2.0,M11.1.0', 'US Alaska Time', -540, ['America/Anchorage', 'America/Juneau', 'America/Sitka', 'America/Nome', 'America/Yakutat']],
      ['HST10', 'US Hawaii Time', -600, ['Pacific/Honolulu']],
      ['CST6', 'Mexico City, Central America (UTC-6)', -360, []],
      ['COT5', 'Colombia, Peru, Ecuador, Panama (UTC-5)', -300, []],
      ['AST4ADT,M3.2.0,M11.1.0', 'Atlantic Canada (UTC-4)', -240, ['America/Halifax', 'America/Moncton', 'America/Glace_Bay', 'Atlantic/Bermuda']],
      ['AST4', 'Puerto Rico, Caribbean, Venezuela, Bolivia (UTC-4)', -240, []],
      ['CLT4CLST,M9.1.0/0,M4.1.0/0', 'Chile (UTC-4)', -240, ['America/Santiago']],
      ['NST3:30NDT,M3.2.0,M11.1.0', 'Newfoundland (UTC-3:30)', -210, ['America/St_Johns']],
      ['BRT3', 'Brazil, Argentina, Uruguay, Paraguay (UTC-3)', -180, []],
      ['FNT2', 'Mid-Atlantic (UTC-2)', -120, []],
      ['AZOT1AZOST,M3.5.0/0,M10.5.0/1', 'Azores (UTC-1)', -60, ['Atlantic/Azores']],
      ['CVT1', 'Cape Verde (UTC-1)', -60, []],
      ['GMT0BST,M3.5.0/1,M10.5.0', 'UK, Ireland (GMT/BST)', 0, ['Europe/London', 'Europe/Dublin', 'Europe/Belfast', 'Europe/Guernsey', 'Europe/Jersey', 'Europe/Isle_of_Man']],
      ['WET0WEST,M3.5.0/1,M10.5.0', 'Portugal, Canary Islands (UTC+0)', 0, ['Europe/Lisbon', 'Atlantic/Canary', 'Atlantic/Madeira', 'Atlantic/Faroe']],
      ['GMT0', 'Iceland, West Africa (UTC+0)', 0, []],
      ['CET-1CEST,M3.5.0,M10.5.0/3', 'Central Europe', 60, ['Europe/']],
      ['WAT-1', 'Nigeria, West Central Africa (UTC+1)', 60, []],
      ['EET-2EEST,M3.5.0/3,M10.5.0/4', 'Eastern Europe (UTC+2)', 120, ['Europe/Athens', 'Europe/Helsinki', 'Europe/Kiev', 'Europe/Kyiv', 'Europe/Bucharest', 'Europe/Sofia', 'Europe/Riga', 'Europe/Tallinn', 'Europe/Vilnius', 'Europe/Chisinau', 'Asia/Nicosia']],
      ['SAST-2', 'South Africa, Central Africa (UTC+2)', 120, []],
      ['MSK-3', 'Moscow, Turkey, Saudi Arabia, East Africa (UTC+3)', 180, ['Europe/Moscow', 'Europe/Istanbul', 'Europe/Minsk']],
      ['IRST-3:30', 'Iran (UTC+3:30)', 210, []],
      ['GST-4', 'Dubai, Gulf, Caucasus (UTC+4)', 240, []],
      ['AFT-4:30', 'Afghanistan (UTC+4:30)', 270, []],
      ['PKT-5', 'Pakistan, Kazakhstan, Uzbekistan (UTC+5)', 300, []],
      ['IST-5:30', 'India, Sri Lanka (UTC+5:30)', 330, []],
      ['NPT-5:45', 'Nepal (UTC+5:45)', 345, []],
      ['BDT-6', 'Bangladesh, Bhutan (UTC+6)', 360, []],
      ['MMT-6:30', 'Myanmar (UTC+6:30)', 390, []],
      ['ICT-7', 'Thailand, Vietnam, Indonesia West (UTC+7)', 420, []],
      ['CST-8', 'China, Singapore, Philippines, Perth (UTC+8)', 480, []],
      ['JST-9', 'Japan, Korea (UTC+9)', 540, []],
      ['ACST-9:30', 'Australia Darwin (UTC+9:30)', 570, []],
      ['ACST-9:30ACDT,M10.1.0,M4.1.0/3', 'Australia Adelaide (UTC+9:30)', 570, ['Australia/Adelaide', 'Australia/Broken_Hill']],
      ['AEST-10', 'Australia Brisbane, Guam (UTC+10)', 600, []],
      ['AEST-10AEDT,M10.1.0,M4.1.0/3', 'Australia Sydney, Melbourne (UTC+10)', 600, ['Australia/Sydney', 'Australia/Melbourne', 'Australia/Hobart', 'Australia/Canberra']],
      ['SBT-11', 'Solomon Islands, New Caledonia (UTC+11)', 660, []],
      ['NZST-12NZDT,M9.5.0,M4.1.0/3', 'New Zealand (UTC+12)', 720, ['Pacific/Auckland']],
      ['FJT-12', 'Fiji, Marshall Islands (UTC+12)', 720, []],
      ['TOT-13', 'Samoa, Tonga (UTC+13)', 780, []],
      ['LINT-14', 'Kiribati Line Islands (UTC+14)', 840, []],
      ['SST11', 'American Samoa, Niue (UTC-11)', -660, []],
      ['TAHT10', 'Tahiti, Cook Islands (UTC-10)', -600, []],
    ];

    // Pick the device timezone from the phone's own zone when it is one we know,
    // else from its standard UTC offset, preferring an option that matches
    // whether the phone observes daylight saving. Anything unrecognised defaults to US Eastern, the device's own
    // default, and the picker stays editable.
    const guessDeviceTz = () => {
      let zone = '';
      try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { /* old engines */ }
      const named = zone && (
        DEVICE_TZ_OPTIONS.find((o) => o[3].includes(zone)) ||
        DEVICE_TZ_OPTIONS.find((o) => o[3].some((z) => z.endsWith('/') && zone.startsWith(z)))
      );
      if (named) return named[0];
      const year = new Date().getFullYear();
      const jan = new Date(year, 0, 1).getTimezoneOffset();
      const jul = new Date(year, 6, 1).getTimezoneOffset();
      // Standard time is the larger offset west, in either hemisphere.
      const minutesEast = -Math.max(jan, jul);
      const hasDst = jan !== jul;
      const byOffset =
        DEVICE_TZ_OPTIONS.find((o) => o[2] === minutesEast && o[0].includes(',') === hasDst) ||
        DEVICE_TZ_OPTIONS.find((o) => o[2] === minutesEast);
      return (byOffset || DEVICE_TZ_OPTIONS[0])[0];
    };

    const pause = (ms) => new Promise((r) => setTimeout(r, ms));

    // Module-level, never returned from an async function: a Capacitor plugin
    // is a Proxy that turns ANY property into a native call, so resolving a
    // promise with one makes JavaScript ask it for `.then` -- a native method
    // that does not exist and never answers. Awaiting one hung setup forever.
    // Harmless on the web, where nothing here is ever called.
    const DeviceWifi = registerPlugin('DeviceWifi');
    // iOS's join call has been seen never to call back at all (the simulator,
    // or a build missing the Hotspot Configuration capability), which would
    // leave a parent staring at a spinner. Bound it.
    const withTimeout = (promise, ms, code) => Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('timed out'), { code })), ms)),
    ]);

    const headerValue = (headers, name) => {
      const key = Object.keys(headers || {}).find((k) => k.toLowerCase() === name);
      return key ? String(headers[key]) : '';
    };

    // Ask a device whether it is online. An unpaired device has no presence
    // topic to watch, so it answers PING on its pairing topic instead. Resent
    // every few seconds: the device is rebooting and rejoining Wi-Fi when this
    // starts, and a ping sent before it subscribed is simply lost.
    function pingDevice(client, code, timeoutMs, isCancelled) {
      return new Promise((resolve) => {
        if (!client || !code) return resolve(false);
        const reply = `doorbell/pairing/reply/${code}`;
        let finished = false;
        const finish = (ok) => {
          if (finished) return;
          finished = true;
          clearInterval(timer); clearTimeout(stop);
          client.removeListener('message', onMessage);
          client.unsubscribe(reply);
          resolve(ok);
        };
        const onMessage = (topic, message) => {
          if (topic === reply && message.toString() === 'PONG') finish(true);
        };
        const send = () => {
          if (isCancelled()) return finish(false);
          if (client.connected) client.publish(`doorbell/pairing/${code}`, 'PING');
        };
        client.on('message', onMessage);
        client.subscribe(reply);
        send();
        const timer = setInterval(send, 4000);
        const stop = setTimeout(() => finish(false), timeoutMs);
      });
    }

    function DeviceWifiSetup({ mode, expectedCode, childName, mqttClient, isDeviceOnline, onDone, onSkip, presetSsid, presetPass }) {
      const isNew = mode === 'new';
      const [phase, setPhase] = useState('INTRO');   // INTRO | WORKING | CHOOSE | OFFLINE | DONE
      const [status, setStatus] = useState('');
      const [error, setError] = useState('');
      // What iOS or the plugin actually reported, shown small under the message.
      // Without it every failure looked like "couldn't find the network".
      const [errorDetail, setErrorDetail] = useState('');
      const [networks, setNetworks] = useState([]);
      // A network the parent just added in Settings, carried in so they do not
      // type it twice. Chosen from the scan if the device can see it, typed in
      // by hand if it cannot.
      const [ssid, setSsid] = useState('');
      const [manualSsid, setManualSsid] = useState(presetSsid || '');
      const [pass, setPass] = useState(presetPass || '');
      const [showPass, setShowPass] = useState(false);
      const [noPass, setNoPass] = useState(false);
      const [passMissing, setPassMissing] = useState(false);
      const passRef = useRef(null);
      const [tz, setTz] = useState(guessDeviceTz);
      const codeRef = useRef('');
      // Set once a join or a first contact has failed: the intro then carries
      // what to try, rather than one red line and a button that did nothing
      // visible last time.
      const [trouble, setTrouble] = useState(false);
      const [showManual, setShowManual] = useState(false);
      const cancelled = useRef(false);
      const onlineRef = useRef(isDeviceOnline);
      onlineRef.current = isDeviceOnline;

      // Leaving the flow part-way must not strand the phone on a network with
      // no internet.
      useEffect(() => {
        wifiSetupRunning.active = true;
        return () => {
          wifiSetupRunning.active = false;
          cancelled.current = true;
          DeviceWifi.leave({ ssid: SETUP_SSID }).catch(() => {});
        };
      }, []);

      const fail = (backTo, message, detail = '') => {
        setPhase(backTo); setError(message); setErrorDetail(detail);
        if (backTo === 'INTRO') setTrouble(true);
      };

      const joinAndScan = async () => {
        setError(''); setErrorDetail(''); setPhase('WORKING'); setStatus('Joining your Dot Dash’s network…');
        try {
          await withTimeout(DeviceWifi.join({ ssid: SETUP_SSID }), 25000, 'JOIN_TIMEOUT');
        } catch (e) {
          const code = e?.code || '';
          const detail = [code, e?.message].filter(Boolean).join(' — ');
          if (code === 'USER_DENIED') {
            return fail('INTRO', 'The app needs to join the “Dot Dash Setup” network to reach your Dot Dash. Tap Next again and choose Join.', detail);
          }
          if (code === 'UNIMPLEMENTED') {
            return fail('INTRO', 'This version of the app can’t set up Wi-Fi yet. Update the app, or use your Dot Dash’s own setup page.', detail);
          }
          if (code === 'JOIN_TIMEOUT') {
            return fail('INTRO', 'iOS didn’t answer when asked to join “Dot Dash Setup”. Close the app completely, reopen it, and try again.', detail);
          }
          return fail('INTRO', 'Couldn’t join the “Dot Dash Setup” network. It can take a few seconds to appear after the screen says WI-FI SETUP.', detail);
        }

        const http = CapacitorHttp;
        // Check in at once, before iOS's captive-portal check gets an answer: the
        // device holds that check for a few seconds after a phone joins, and a
        // check-in inside the hold means the setup page never pops up over the
        // app. Cheap and retried fast; firmware without /app_hello just serves
        // its setup page here, and ?app=1 on the scan below still covers it.
        for (const t0 = Date.now(); Date.now() - t0 < 6000;) {
          if (cancelled.current) return;
          try {
            await http.get({ url: `${PORTAL}/app_hello`, connectTimeout: 700, readTimeout: 1500 });
            break;
          } catch (e) { await new Promise((r) => setTimeout(r, 250)); }
        }

        setStatus('Finding Wi-Fi networks your Dot Dash can see…');
        // The first requests can fail while iOS finishes joining, or while it
        // shows the local network permission prompt -- so keep trying briefly.
        for (let attempt = 0; attempt < 8; attempt++) {
          if (cancelled.current) return;
          try {
            // ?app=1 tells the device this is the app, so it stops answering
            // Apple's captive-portal check with the setup page -- which is what
            // pops that page up over the app. Joining by hand never sends it.
            const res = await http.get({ url: `${PORTAL}/scan_wifi?app=1`, connectTimeout: 4000, readTimeout: 12000 });
            if (res.status === 200) {
              const code = headerValue(res.headers, 'x-pairing-code').trim().toUpperCase();
              if (!isNew && code && expectedCode && code !== expectedCode) {
                return fail('INTRO', `That looks like a different Dot Dash (code ${code}). Make sure you’re setting up ${childName ? `${childName}’s` : 'the right'} Dot Dash.`);
              }
              codeRef.current = code;
              const seen = [...new Set(String(res.data || '').split('\n').map((n) => n.trim()).filter(Boolean))];
              setNetworks(seen);
              if (presetSsid) setSsid(seen.includes(presetSsid) ? presetSsid : '__other__');
              else setSsid(seen[0] || '__other__');
              setPhase('CHOOSE');
              return;
            }
          } catch (e) {}
          await pause(2500);
        }
        fail('INTRO', 'Joined the setup network, but couldn’t reach your Dot Dash. If iOS asked about finding devices on your local network, tap Allow, then try again.');
      };

      const connect = async () => {
        const chosen = ssid === '__other__' ? manualSsid.trim() : ssid;
        if (!chosen) return setError('Choose a network, or type its name.');
        if (!pass && !noPass) { setPassMissing(true); passRef.current?.focus(); return; }
        setError(''); setPhase('WORKING'); setStatus(`Connecting your Dot Dash to ${chosen}…`);

        const http = CapacitorHttp;
        const wifi = DeviceWifi;
        const post = (path, data) => http.post({
          url: `${PORTAL}${path}`,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          data, connectTimeout: 5000, readTimeout: 8000,
        });

        try { await post('/connect_wifi', { ssid: chosen, pass }); }
        catch (e) {
          try { await withTimeout(wifi.join({ ssid: SETUP_SSID }), 25000, 'JOIN_TIMEOUT'); await post('/connect_wifi', { ssid: chosen, pass }); }
          catch (e2) { return fail('CHOOSE', 'Lost touch with your Dot Dash. Check it still says WI-FI SETUP, then try again.'); }
        }

        let joined = false;
        let why = '';
        for (let i = 0; i < 12 && !cancelled.current; i++) {
          await pause(2000);
          try {
            const res = await http.get({ url: `${PORTAL}/wifi_status`, connectTimeout: 4000, readTimeout: 4000 });
            const state = String(res.data).trim();
            // CONNECTED means the device joined THE NETWORK ASKED FOR: current
            // firmware checks the name before saying so. It used to answer for
            // whatever the radio happened to be on -- a network it remembered
            // from before, say -- and setup carried on as though the chosen one
            // had worked.
            if (state === 'CONNECTED') { joined = true; break; }
            if (state === 'FAILED') { why = headerValue(res.headers, 'x-wifi-error').trim().toUpperCase(); break; }
          } catch (e) {
            // While the device tries the home network its radio moves to the
            // router's channel, which can briefly drop the phone off the setup
            // network. Rejoin and keep polling.
            try { await withTimeout(wifi.join({ ssid: SETUP_SSID }), 15000, 'JOIN_TIMEOUT'); } catch (_) {}
          }
        }
        if (cancelled.current) return;
        if (!joined) {
          if (why === 'NOT_FOUND') return fail('CHOOSE', `Your Dot Dash couldn’t find “${chosen}”. Check the name, and that the network is in range of the device (2.4GHz only).`);
          return fail('CHOOSE', `Your Dot Dash couldn’t join “${chosen}”. Check the password and try again.`);
        }

        setStatus('Saving…');
        // Timezone only for a new device. An existing one keeps its own -- the
        // device only overwrites it when one is sent.
        // 409 means the device is no longer on that network after all, and it
        // refuses to store credentials it could not use. Anything else dropping
        // is expected: the device restarts as it replies.
        try {
          const res = await post('/save_and_reboot', isNew ? { ssid: chosen, pass, tz } : { ssid: chosen, pass });
          if (res.status === 409) return fail('CHOOSE', `Your Dot Dash dropped off “${chosen}” before it could save it. Check the password and try again.`);
        } catch (e) {}
        await comeHome();
      };

      const comeHome = async () => {
        setError(''); setPhase('WORKING'); setStatus('Reconnecting your phone to your home internet…');
        try { await DeviceWifi.leave({ ssid: SETUP_SSID }); } catch (e) {}
        for (let i = 0; i < 45 && !cancelled.current && !(mqttClient && mqttClient.connected); i++) await pause(1000);

        // A new device on firmware too old to report its code cannot be pinged,
        // and has no presence topic either -- so there is nothing to wait for
        // here. Hand over to the manual code screen, whose claim is itself the
        // online check. Waiting would sit out the full timeout and then call a
        // perfectly healthy device offline.
        if (isNew && !codeRef.current) return onDone('');

        setStatus('Waiting for your Dot Dash to come online…');
        let online = false;
        if (codeRef.current) {
          online = await pingDevice(mqttClient, codeRef.current, 90000, () => cancelled.current);
        } else {
          // Firmware too old to report a code or answer a ping: fall back to the
          // presence a paired device already publishes.
          for (let i = 0; i < 90 && !cancelled.current && !online; i++) {
            if (onlineRef.current && onlineRef.current()) online = true; else await pause(1000);
          }
        }
        if (cancelled.current) return;
        if (!online) return setPhase('OFFLINE');
        if (isNew) return onDone(codeRef.current);
        setPhase('DONE');
      };

      const Step = ({ n, children }) => (
        <div className="flex items-start">
          <div className="bg-accent text-accent-ink font-bold rounded-full w-6 h-6 flex items-center justify-center shrink-0 mt-0.5 text-sm">{n}</div>
          <p className="ml-3 text-ink">{children}</p>
        </div>
      );

      return (
        <div className="w-full max-w-sm my-auto text-left space-y-4" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
          {phase === 'INTRO' && (
            <>
              <SlideCard s={{
                eyebrow: "On the Dot Dash", head: "Open Wi-Fi setup",
                body: <>Press <strong className="font-bold">SELECT</strong> (front button) until you see TOOLS. Then press <strong className="font-bold">ENTER</strong> (top button) twice.</>,
                pic: <OpenSetupMocks />,
                see: "The screen says WI-FI SETUP.",
              }} />
              <p className="bg-sunken rounded-control p-3 text-sm text-muted leading-relaxed">
                Next, iOS will ask to join <strong className="font-bold">Dot Dash Setup</strong>. Tap <strong className="font-bold">Join</strong>, and <strong className="font-bold">Allow</strong> if it asks about devices on your local network. Then you'll pick your Wi-Fi here in the app.
              </p>
              {error && (
                <div className="text-danger text-sm bg-sunken p-3 rounded-control">
                  {error}
                  {errorDetail && <div className="mt-2 text-[13px] text-danger font-device break-words">{errorDetail}</div>}
                </div>
              )}
              {trouble && (
                <div className="bg-sunken border border-rule rounded-control p-4 text-sm text-ink space-y-2">
                  <div className="font-bold text-ink">If it doesn’t work, try this</div>
                  <ul className="list-disc list-outside pl-5 space-y-1.5 leading-relaxed">
                    <li>Check your Dot Dash still says <strong>WI-FI SETUP</strong>. If not, open <SettingsIcon className="inline w-4 h-4 align-text-bottom" /> <strong>TOOLS &rarr; WIFI</strong> again.</li>
                    <li>Hold your phone next to your Dot Dash.</li>
                    <li>On your iPhone, open Settings &rarr; Wi-Fi and turn Wi-Fi <strong>off, then on</strong>. Come back and tap Next.</li>
                    <li>Still stuck? Turn your Dot Dash off and on, then open <strong>TOOLS &rarr; WIFI</strong> again.</li>
                  </ul>
                  <button onClick={() => setShowManual((v) => !v)} className="text-accent font-bold pt-1">
                    {showManual ? 'Hide' : 'Set it up without the app'}
                  </button>
                  {showManual && (
                    <ol className="list-decimal list-outside pl-5 space-y-1.5 leading-relaxed border-t border-rule pt-2">
                      <li>Open your iPhone’s Settings &rarr; Wi-Fi.</li>
                      <li>Join <strong>Dot Dash Setup</strong>.</li>
                      <li>A setup page opens by itself. If it doesn’t, open Safari and go to <strong>192.168.4.1</strong>.</li>
                      <li>Follow it, then come back here{isNew ? ' and tap “My Dot Dash is already on Wi-Fi”' : ''}.</li>
                    </ol>
                  )}
                </div>
              )}
              <button onClick={joinAndScan} className="w-full bg-accent text-accent-ink font-bold py-4 rounded-control">{trouble ? 'Try again' : 'Next'}</button>
              {isNew && onSkip && (
                <button onClick={onSkip} className="w-full text-accent text-sm font-bold py-2">My Dot Dash is already on Wi-Fi</button>
              )}
            </>
          )}

          {phase === 'WORKING' && (
            <div className="flex flex-col items-center text-center space-y-5 py-10">
              <Mark grid={48} px={96} title="Loading" className="text-ink animate-pulse" />
              <p className="text-ink font-bold">{status}</p>
            </div>
          )}

          {phase === 'CHOOSE' && (
            <>
              <div className="text-xs font-bold uppercase tracking-widest text-accent">In this app</div>
              <h2 className="text-xl font-bold text-ink">{isNew ? 'Enter your home Wi-Fi' : 'Choose the Wi-Fi'}</h2>
              <p className="text-base text-ink leading-relaxed">Pick your network and type its password. These are the networks your Dot Dash can see from where it is.</p>
              {error && <div className="text-danger text-sm bg-sunken p-3 rounded-control">{error}</div>}
              <div className="bg-sunken border border-rule rounded-control divide-y divide-rule max-h-64 overflow-y-auto">
                {networks.map((n) => (
                  <button key={n} onClick={() => setSsid(n)} className="w-full flex items-center justify-between px-4 py-3 text-left">
                    <span className={`truncate ${ssid === n ? 'font-bold text-ink' : 'text-ink'}`}>{n}</span>
                    {ssid === n && <span className="w-3 h-3 rounded-full bg-accent shrink-0 ml-3" />}
                  </button>
                ))}
                <button onClick={() => setSsid('__other__')} className="w-full flex items-center justify-between px-4 py-3 text-left">
                  <span className={ssid === '__other__' ? 'font-bold text-ink' : 'text-muted'}>Other network…</span>
                  {ssid === '__other__' && <span className="w-3 h-3 rounded-full bg-accent shrink-0 ml-3" />}
                </button>
              </div>
              {ssid === '__other__' && (
                <input type="text" placeholder="Network name" autoCapitalize="none" autoCorrect="off"
                  className="w-full bg-sunken px-4 py-3 rounded-control outline-none border border-rule focus:border-accent"
                  value={manualSsid} onChange={(e) => setManualSsid(e.target.value)} />
              )}
              <div>
                <div className="text-sm font-bold text-ink uppercase tracking-wider mb-1">Wi-Fi password</div>
                <div className="relative">
                  <input ref={passRef} type={showPass ? 'text' : 'password'} placeholder="Type your Wi-Fi password" autoComplete="off" autoCapitalize="none" autoCorrect="off"
                    disabled={noPass}
                    className={`w-full bg-sunken pl-4 pr-12 py-3 rounded-control outline-none border-2 font-bold disabled:opacity-50 ${passMissing ? 'border-danger' : 'border-accent'}`}
                    value={pass} onChange={(e) => { setPass(e.target.value); setPassMissing(false); }} />
                  <button type="button" onClick={() => setShowPass((v) => !v)} aria-label={showPass ? 'Hide password' : 'Show password'}
                    className="absolute inset-y-0 right-0 px-3 flex items-center text-muted active:text-muted">
                    {showPass ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                  </button>
                </div>
                {passMissing && <div className="text-danger text-sm mt-1">Type your Wi-Fi password first.</div>}
                <label className="flex items-center gap-2 mt-2 text-sm text-muted">
                  <input type="checkbox" checked={noPass}
                    onChange={(e) => { setNoPass(e.target.checked); setPassMissing(false); if (e.target.checked) setPass(''); }} />
                  My network has no password
                </label>
              </div>
              {isNew && (
                <div>
                  <div className="text-[13px] font-bold text-muted uppercase tracking-wider mb-1">Timezone</div>
                  <select value={tz} onChange={(e) => setTz(e.target.value)}
                    className="w-full bg-sunken px-4 py-3 rounded-control outline-none border border-rule">
                    {DEVICE_TZ_OPTIONS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                  </select>
                </div>
              )}
              <button onClick={connect} className={`w-full bg-accent text-accent-ink font-bold py-4 rounded-control ${!pass && !noPass ? 'opacity-50' : ''}`}>Connect</button>
            </>
          )}

          {phase === 'OFFLINE' && (
            <>
              <h2 className="text-2xl font-bold text-center">Not online yet</h2>
              <p className="text-muted text-center">Your Dot Dash hasn’t come online. It can take a minute after restarting.</p>
              <p className="text-muted text-sm text-center">If its screen says <strong>WI-FI SETUP</strong> again, the network didn’t take — start over and check the password.</p>
              <button onClick={comeHome} className="w-full bg-accent text-accent-ink font-bold py-4 rounded-control">Keep waiting</button>
              <button onClick={() => { setError(''); setPhase('INTRO'); }} className="w-full bg-card text-ink font-bold py-4 rounded-control border border-rule">Start over</button>
            </>
          )}

          {phase === 'DONE' && (
            <div className="text-center space-y-4 py-6">
              <div className="w-16 h-16 rounded-full bg-sunken text-ok flex items-center justify-center mx-auto"><Wifi className="w-8 h-8" /></div>
              <h2 className="text-2xl font-bold">Connected</h2>
              <p className="text-muted">{childName ? `${childName}’s Dot Dash` : 'Your Dot Dash'} is back online.</p>
              <div className="flex justify-center"><div className="w-full max-w-[176px]"><OledOnline clock /></div></div>
              <button onClick={() => onDone(codeRef.current)} className="w-full bg-accent text-accent-ink font-bold py-4 rounded-control">Back to Settings</button>
            </div>
          )}
        </div>
      );
    }

    function OnboardingWizard({ user, parentProfile, setParentProfile, mqttClient, appId, onComplete, onCancel }) {
      // The iOS app sets Wi-Fi up itself, so it starts there. The web app cannot
      // (see DeviceWifiSetup) and keeps asking whether the device is online.
      const [step, setStep] = useState(isNativeApp() ? 'WIFI_SETUP' : 'WIFI_CHECK');
      // The pairing code the device handed over during in-app Wi-Fi setup. When
      // set, the link happens as soon as the child's ID is chosen and the manual
      // code screen is skipped.
      const [autoCode, setAutoCode] = useState('');
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');

      const [childName, setChildName] = useState('');
      const [childPin, setChildPin] = useState('');
      const [pairingCode, setPairingCode] = useState('');
      const [parentName, setParentName] = useState('');
      const [parentPin, setParentPin] = useState('');
      const [friendId, setFriendId] = useState('');
      const [friends, setFriends] = useState([]);
      const [claimedMac, setClaimedMac] = useState(null);

      const checkUniqueness = async (idString) => {
        const hash = await hashId(idString);
        const docRef = doc(db, 'artifacts', appId, 'public', 'data', 'identities', hash);
        const snap = await getDoc(docRef);
        return !snap.exists();
      };

      const handleChildIdSubmit = async () => {
         setError(''); setLoading(true);
         const cName = childName.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
         const cPin = childPin.trim();
         if (cName.length < 2 || cPin.length !== 4 || isNaN(cPin)) {
             setLoading(false); return setError("Enter a valid name and a 4-digit birthday (MMDD).");
         }
         
         const isUnique = await checkUniqueness(cName + cPin);
         if (!isUnique) {
             setLoading(false); return setError("This combination is taken! Please choose a different PIN or Name.");
         }
         
         setChildName(cName); setChildPin(cPin);
         if (autoCode) return claimDevice(autoCode, cName, cPin, 'CHILD_ID');
         setLoading(false); setStep('PAIRING');
      };

      const handlePairingSubmit = () => {
         setError('');
         const cleanCode = pairingCode.trim().toUpperCase();
         if (cleanCode.length !== 6) return setError("Code must be 6 characters.");
         claimDevice(cleanCode, childName, childPin, 'PAIRING');
      };

      // Claim the device over MQTT. Takes the name and PIN as arguments rather
      // than reading state, because the in-app Wi-Fi path calls this in the same
      // tick that sets them. `from` is the screen a failure returns to; a failed
      // automatic link drops to the manual code screen, code already filled in.
      const claimDevice = async (cleanCode, childName, childPin, from) => {
         setError(''); setLoading(true);

         const replyTopic = `doorbell/pairing/reply/${cleanCode}`;
         mqttClient.subscribe(replyTopic);

         const timeout = setTimeout(() => {
            setLoading(false); setError("Could not find device. Ensure it is powered on and connected to Wi-Fi.");
            mqttClient.unsubscribe(replyTopic);
            mqttClient.removeListener('message', messageHandler);
            if (from === 'CHILD_ID') { setPairingCode(cleanCode); setStep('PAIRING'); }
         }, 15000);

         const messageHandler = async (topic, message) => {
            if (topic === replyTopic) {
               const payload = message.toString();
               const parts = payload.split(',');
               // The same reply topic carries PONG for the online check, and a
               // late one can land here. Only a claim reply ends the wait.
               if (parts.length < 3) return;
               clearTimeout(timeout);
               if (parts.length >= 3) {
                  const mac = parts[0];
                  
                  const childHash = await hashId(childName + childPin);
                  const initialFriends = parentProfile?.virtualId ? [parentProfile.virtualId] : [];
                  
                  await setDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'devices', mac), {
                     pairingCode: cleanCode,
                     hashedId: childHash,
                     identity: { name: childName, pin: childPin },
                     friends: initialFriends, 
                     phrases: defaultPhrases
                  });

                  await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'identities', childHash), {
                     owner: user.uid, idString: childName+childPin, type: 'child'
                  });
                  // The broker refuses commands to a device this parent's login
                  // does not cover yet -- silently -- so the first sync below must
                  // wait for the records just written to be granted.
                  await ensureBrokerAccess(user, [childHash, parentProfile?.virtualId ? await hashId(parentProfile.virtualId) : null]);

                  setClaimedMac(mac);
                  setLoading(false);
                  
                  if (!parentProfile?.virtualId) {
                      setStep('PARENT_ID');
                  } else {
                      setFriends(initialFriends); 
                      setStep('ADD_FRIENDS');
                      mqttClient.publish(`doorbell/cmd/${childHash}`, `CMD,SYNC_FRIENDS,${parentProfile.virtualId}`, {qos: 1, retain: true});
                      mqttClient.publish(`doorbell/cmd/${childHash}`, `CMD,SYNC_PHRASES,${defaultPhrases.join('|')}`, {qos: 1, retain: true});
                  }
               }
               mqttClient.unsubscribe(replyTopic);
               mqttClient.removeListener('message', messageHandler);
            }
         };
         mqttClient.on('message', messageHandler);

         const pIdPayload = parentProfile?.virtualId || 'PENDING';
         mqttClient.publish(`doorbell/pairing/${cleanCode}`, `CLAIM,${pIdPayload},${childName},${childPin}`);
      };

      const handleParentIdSubmit = async () => {
         setError(''); setLoading(true);
         const pName = parentName.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
         const pPin = parentPin.trim();
         if (pName.length < 2 || pPin.length !== 4 || isNaN(pPin)) {
             setLoading(false); return setError("Enter a valid name and a 4-digit birthday (MMDD).");
         }
         const pId = pName + pPin;

         const isUnique = await checkUniqueness(pId);
         if (!isUnique) { setLoading(false); return setError("That base call sign is taken. Try adding a number to the end (e.g. DAD99)."); }

         const profileRef = doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'parent');
         await setDoc(profileRef, { email: user.email || 'anonymous', virtualId: pId });
         setParentProfile({ virtualId: pId });

         const pHash = await hashId(pId);
         await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'identities', pHash), {
            owner: user.uid, idString: pId, type: 'parent'
         });

         const childHash = await hashId(childName + childPin);
         const devRef = doc(db, 'artifacts', appId, 'users', user.uid, 'devices', claimedMac);
         await updateDoc(devRef, { friends: [pId] });
         await ensureBrokerAccess(user, [pHash, childHash]);
         mqttClient.publish(`doorbell/cmd/${childHash}`, `CMD,SYNC_FRIENDS,${pId}`, {qos: 1, retain: true});

         setFriends([pId]);
         setLoading(false); setStep('ADD_FRIENDS');
      };

      const handleAddFriend = async () => {
         if (!friendId.trim()) return;
         const fId = friendId.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
         
         const devRef = doc(db, 'artifacts', appId, 'users', user.uid, 'devices', claimedMac);
         const snap = await getDoc(devRef);
         const currentFriends = snap.exists() ? (snap.data().friends || []) : [];
         
         let updatedFriends = [...new Set([parentProfile.virtualId, ...currentFriends].filter(Boolean))];
         
         if (!updatedFriends.includes(fId)) {
             updatedFriends.push(fId);
             await updateDoc(devRef, { friends: updatedFriends });
             
             const childHash = await hashId(childName + childPin);
             mqttClient.publish(`doorbell/cmd/${childHash}`, `CMD,SYNC_FRIENDS,${updatedFriends.join('|')}`, {qos: 1, retain: true});
             setFriends(updatedFriends);
         }
         setFriendId('');
      };

      const displayFriends = [...new Set([parentProfile?.virtualId, ...friends].filter(Boolean))];

      return (
        <div className="fixed inset-0 z-50 bg-ground overflow-y-auto flex flex-col">
           <div className="p-4 shrink-0 relative flex items-center justify-center" style={{ paddingTop: 'max(3rem, calc(env(safe-area-inset-top) + 1rem))' }}>
               <button onClick={onCancel} className="absolute left-4 p-2 text-muted hover:text-ink font-bold flex items-center transition-colors">
                  <ArrowLeft className="w-5 h-5 mr-1"/> Back
               </button>
               {/* The Back button is absolutely positioned over this row, so the
                   title has to keep clear of it on both sides -- at 375px the
                   centred title and the button were overlapping. */}
               <h1 className="font-device text-[20px] text-center px-16 leading-tight">Setup Dot Dash</h1>
           </div>
           
           <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
             
             {step === 'WIFI_SETUP' && (
                <DeviceWifiSetup
                   mode="new"
                   mqttClient={mqttClient}
                   onDone={(code) => {
                      // An old device reports no code; it still gets Wi-Fi, and
                      // pairs through the manual code screen as before.
                      setAutoCode(code || '');
                      if (code) setPairingCode(code);
                      setStep('CHILD_ID');
                   }}
                   onSkip={() => setStep('CHILD_ID')} />
             )}

             {step === 'WIFI_CHECK' && (
                <div className="w-full max-w-sm my-auto space-y-6">
                   <div className="mb-8">
                     <h2 className="text-xl font-bold">Is your Dot Dash on Wi-Fi yet?</h2>
                     <p className="text-sm text-muted mt-2">A Wi-Fi symbol in the top-right corner of its screen means yes. A crossed-out circle means no. Not sure? Choose No.</p>
                   </div>
                   <button onClick={()=>setStep('CHILD_ID')} className="w-full bg-accent text-accent-ink font-bold py-4 rounded-control">Yes, it's connected</button>
                   <button onClick={()=>setStep('WIFI_INSTRUCT')} className="w-full bg-card text-ink font-bold py-4 rounded-control border border-rule">No, set it up now</button>
                </div>
             )}

             {step === 'WIFI_INSTRUCT' && (
                <div className="w-full max-w-sm my-auto text-left space-y-4">
                   <WifiSetupSlides onDone={()=>setStep('CHILD_ID')} />
                </div>
             )}

             {step === 'CHILD_ID' && (
                <div className="w-full max-w-sm my-auto space-y-4">
                   {autoCode && <div className="text-ok text-sm bg-sunken p-3 rounded-control font-bold">Your Dot Dash is online.</div>}
                   <h2 className="text-xl font-bold mb-2">Create a Dot Dash call sign</h2>
                   <p className="text-muted mb-6">Choose a name and a birthday (MMDD) for this Dot Dash. Together they make the call sign for this Dot Dash.</p>
                   {error && <div className="text-danger text-sm bg-sunken p-3 rounded-control">{error}</div>}
                   <input type="text" placeholder="Name (e.g. ARTHUR)" className="w-full bg-sunken px-4 py-4 rounded-control outline-none font-device placeholder:normal-case uppercase text-lg border border-rule focus:border-accent" value={childName} onChange={e=>setChildName(e.target.value)} />
                   <input type="text" placeholder="Birthday (MMDD)" maxLength="4" className="w-full bg-sunken px-4 py-4 rounded-control outline-none font-device placeholder:normal-case uppercase text-lg border border-rule focus:border-accent" value={childPin} onChange={e=>setChildPin(e.target.value.replace(/\D/g, ''))} />
                   <button onClick={handleChildIdSubmit} disabled={loading} className="w-full bg-accent text-accent-ink font-bold py-4 rounded-control mt-4 disabled:bg-rule disabled:text-muted">
                     {loading ? (autoCode ? 'Linking your Dot Dash...' : 'Checking...') : 'Next'}
                   </button>
                </div>
             )}

             {step === 'PAIRING' && (
                <div className="w-full max-w-sm my-auto space-y-4">
                   <h2 className="text-xl font-bold mb-2">Link Your Device</h2>
                   <p className="text-muted mb-6 text-left">On your Dot Dash, go to <SettingsIcon className="inline w-4 h-4 align-text-bottom" /> <strong>TOOLS &gt; LINK CODE</strong> (PAIRING on older Dot Dashes) and enter the 6-character code it shows below.</p>
                   {error && <div className="text-danger text-sm bg-sunken p-3 rounded-control">{error}</div>}
                   <input type="text" placeholder="AB-12-CD" maxLength="8" className="w-full bg-sunken px-4 py-4 rounded-control outline-none font-device placeholder:normal-case text-center uppercase text-2xl tracking-widest border border-rule focus:border-accent" value={pairingCode} onChange={e=>setPairingCode(e.target.value.toUpperCase())} />
                   <button onClick={handlePairingSubmit} disabled={loading} className="w-full bg-accent text-accent-ink font-bold py-4 rounded-control mt-4 disabled:bg-rule disabled:text-muted">
                     {loading ? 'Searching for device...' : 'Link Device'}
                   </button>
                   
                   <div className="mt-6 bg-sunken border border-rule rounded-control p-4 text-left">
                     <div className="flex items-start">
                        <div className="shrink-0 mt-0.5">
                           <Info className="w-5 h-5 text-accent" />
                        </div>
                        <div className="ml-3">
                           <h3 className="text-sm font-bold text-accent">Can't find the link code?</h3>
                           <p className="text-sm text-accent mt-1 leading-relaxed">
                             Make sure your device is up to date. Go to <SettingsIcon className="inline w-4 h-4 align-text-bottom" /> <strong>TOOLS &rarr; UPDATE</strong> to download the latest firmware.
                           </p>
                        </div>
                     </div>
                   </div>
                </div>
             )}

             {step === 'PARENT_ID' && (
                <div className="w-full max-w-sm my-auto space-y-4">
                   <h2 className="text-xl font-bold mb-2">Set up your base call sign</h2>
                   <p className="text-muted mb-6">This is what a Dot Dash shows when you message it (e.g. MOM0101).</p>
                   {error && <div className="text-danger text-sm bg-sunken p-3 rounded-control">{error}</div>}
                   <input type="text" placeholder="Dad, Mama or Your Name" maxLength="10" className="w-full bg-sunken px-4 py-4 rounded-control outline-none font-device placeholder:normal-case uppercase text-lg border border-rule focus:border-accent" value={parentName} onChange={e=>setParentName(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
                   <input type="text" placeholder="Birthday (MMDD)" maxLength="4" className="w-full bg-sunken px-4 py-4 rounded-control outline-none font-device placeholder:normal-case uppercase text-lg border border-rule focus:border-accent" value={parentPin} onChange={e=>setParentPin(e.target.value.replace(/\D/g, ''))} />
                   <button onClick={handleParentIdSubmit} disabled={loading} className="w-full bg-accent text-accent-ink font-bold py-4 rounded-control mt-4 disabled:bg-rule disabled:text-muted">
                     {loading ? 'Checking...' : 'Save base call sign'}
                   </button>
                </div>
             )}

             {step === 'ADD_FRIENDS' && (
                <div className="w-full max-w-sm my-auto space-y-4">
                   <h2 className="text-xl font-bold mb-2">Add friends</h2>
                   <p className="text-muted mb-6">Enter a call sign — another Dot Dash{SHOW_PHONE_CONTACTS ? ', a base, or a phone patch' : ' or a base'} — to add it to this Dot Dash’s friends.</p>
                   
                   <ul className="space-y-2 mb-4 text-left">
                     {displayFriends.map((f, i) => (
                       <li key={i} className="font-bold text-ink bg-sunken p-3 rounded-control">
                          {f} {f === parentProfile?.virtualId && <span className="text-[13px] text-accent font-normal ml-1">(You)</span>}
                       </li>
                     ))}
                   </ul>

                   <div className="flex space-x-2">
                     <input type="text" placeholder="Call sign" className="flex-1 bg-sunken px-4 py-3 rounded-control outline-none font-device placeholder:normal-case uppercase border border-rule" value={friendId} onChange={e=>setFriendId(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
                     <button onClick={handleAddFriend} className="bg-accent text-accent-ink font-bold px-6 rounded-control">Add</button>
                   </div>
                   
                   <button onClick={onComplete} className="w-full bg-accent text-accent-ink font-bold py-4 rounded-control mt-8">Finish Setup</button>
                </div>
             )}

           </div>
        </div>
      );
    }

    // ==============================================
    //           SETTINGS & DEVICE MANAGEMENT
    // ==============================================
    function SettingsView({ onContactMode = null, user, parentProfile, devices, activeChildId, setActiveChildId, activeDevice, mqttClient, appId, startAddDeviceFlow, childOnlineStatus, deviceWifi, deviceArcade = {}, deviceTypewriter = {}, deviceFirmware = {}, deviceContacts = {}, devicePoints = {}, deviceArcadeRules = {}, deviceSeen = {}, deviceFinding = {}, setDeviceFinding = () => {}, findAsked = {}, setFindAsked = () => {} }) {
       const [unlinkMode, setUnlinkMode] = useState(false);
       // A device that cannot be switched on: replace it (same child ID, carried
       // over) or release it without the on-screen code Unlink asks for.
       const [brokenMode, setBrokenMode] = useState(false);
       const [unlinkCode, setUnlinkCode] = useState('');
       const [newFriendId, setNewFriendId] = useState('');
       const [newPhrase, setNewPhrase] = useState('');
       const [openFriends, setOpenFriends] = useState(false);
       const [openMessages, setOpenMessages] = useState(false);
       const [openWifi, setOpenWifi] = useState(false);
       const [openArcade, setOpenArcade] = useState(false);
       const [openTypewriter, setOpenTypewriter] = useState(false);
       const [openAdvanced, setOpenAdvanced] = useState(false);
       // { deviceId, fromBuild, msg } while an update the app asked for is pending.
       const [betaUpdate, setBetaUpdate] = useState(null);
       const [newSsid, setNewSsid] = useState('');
       const [newWifiPass, setNewWifiPass] = useState('');
       const [revealed, setRevealed] = useState({});
       const [wifiSyncMsg, setWifiSyncMsg] = useState('');
       const [wifiSetupOpen, setWifiSetupOpen] = useState(false);
       // Web only: the same button opens the steps instead of running the flow.
       const [wifiHelpOpen, setWifiHelpOpen] = useState(false);
       // Asked after a network is added: saved for another day, or wanted now?
       const [wifiWhen, setWifiWhen] = useState(null);       // { ssid, pass } | null
       const [wifiPreset, setWifiPreset] = useState(null);   // handed to the setup flow
       const [showNewPass, setShowNewPass] = useState(false);
       const [keyReset, setKeyReset] = useState({ busy: false, msg: '' });
       // Phone contacts: every one this parent has, on any device, from the SMS
       // bridge. null until first loaded (and while the bridge is unreachable).
       const [smsContacts, setSmsContacts] = useState(null);
       const [phoneForm, setPhoneForm] = useState(null);      // { name, phone, busy, error } while adding
       const [smsNote, setSmsNote] = useState('');
       const [inviteFor, setInviteFor] = useState(null);      // the contact just added, whose invite the note offers
       const [inviteCopied, setInviteCopied] = useState(false);
       const [linkForm, setLinkForm] = useState(null);        // { name, busy, error } while adding someone by link

       // ---------- ARCADE SWITCH ----------
       // Firestore holds what the PARENT chose (absent means on, which is every
       // device paired before this switch existed). The device reports what it
       // is actually doing. They are allowed to disagree for a while -- a device
       // can be asleep -- and the disagreement is shown rather than hidden.
       const arcadeWanted = activeDevice?.arcadeEnabled !== false;
       const arcadeReported = activeDevice ? deviceArcade[activeDevice.id] : undefined;
       const arcadeOnline = !!(activeDevice && childOnlineStatus?.[activeDevice.id]);
       const lastArcadeSend = useRef({});

       const sendArcade = (dev, on) => {
         if (!mqttClient || !dev?.hashedId) return;
         lastArcadeSend.current[dev.id] = Date.now();
         mqttClient.publish(`doorbell/cmd/${dev.hashedId}`, `CMD,SET_ARCADE,${on ? 1 : 0}`, { qos: 1, retain: true });
       };

       const handleToggleArcade = async () => {
         if (!activeDevice) return;
         const next = !arcadeWanted;
         await updateDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'devices', activeDevice.id), { arcadeEnabled: next });
         sendArcade(activeDevice, next);
       };

       // The command topic holds ONE retained command. Change the Wi-Fi list
       // while a device is asleep and that command replaces this one, so the
       // switch would silently never arrive. When the device is online and
       // reports something other than what the parent chose, send it again --
       // at most every 20 seconds, so a device on old firmware that never
       // answers is not hammered.
       useEffect(() => {
         if (!activeDevice || !arcadeOnline || arcadeReported === undefined) return;
         if (arcadeReported === arcadeWanted) return;
         if (Date.now() - (lastArcadeSend.current[activeDevice.id] || 0) < 20000) return;
         sendArcade(activeDevice, arcadeWanted);
       }, [activeDevice?.id, arcadeOnline, arcadeReported, arcadeWanted]);

       // The two limits the arcade puts on play: points to unlock a game, and
       // nothing after 8pm. Both stay ON unless the owner lifts them, so a Dot
       // Dash behaves the same out of the box as it always has. Same shape as
       // the switch above: the owner's choice on the record, the device's own
       // report, and a resend while they disagree.
       const rulesWanted = {
         free: activeDevice?.arcadeFreePlay === true,
         late: activeDevice?.arcadeLatePlay === true,
       };
       const rulesReported = activeDevice ? deviceArcadeRules[activeDevice.id] : undefined;
       const lastRulesSend = useRef({});

       const sendRule = (dev, which, on) => {
         if (!mqttClient || !dev?.hashedId) return;
         lastRulesSend.current[dev.id] = Date.now();
         const cmd = which === 'free' ? 'SET_FREEPLAY' : 'SET_LATEPLAY';
         mqttClient.publish(`doorbell/cmd/${dev.hashedId}`, `CMD,${cmd},${on ? 1 : 0}`, { qos: 1, retain: true });
       };

       const handleToggleRule = async (which) => {
         if (!activeDevice) return;
         const next = !rulesWanted[which];
         const field = which === 'free' ? 'arcadeFreePlay' : 'arcadeLatePlay';
         await updateDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'devices', activeDevice.id), { [field]: next });
         sendRule(activeDevice, which, next);
       };

       useEffect(() => {
         if (!activeDevice || !arcadeOnline || rulesReported === undefined) return;
         if (Date.now() - (lastRulesSend.current[activeDevice.id] || 0) < 20000) return;
         for (const which of ['free', 'late']) {
           if (rulesReported[which] !== rulesWanted[which]) sendRule(activeDevice, which, rulesWanted[which]);
         }
       }, [activeDevice?.id, arcadeOnline, rulesReported?.free, rulesReported?.late, rulesWanted.free, rulesWanted.late]);

       // ---------- DOT DASH MODE (morse typewriter) ----------
       // Same shape as the arcade switch: the parent's choice in Firestore
       // (absent means on), the device's own report, and a resend when they
       // disagree while it is online.
       const typewriterWanted = activeDevice?.morseTypewriter !== false;
       const typewriterReported = activeDevice ? deviceTypewriter[activeDevice.id] : undefined;
       const lastTypewriterSend = useRef({});

       const sendTypewriter = (dev, on) => {
         if (!mqttClient || !dev?.hashedId) return;
         lastTypewriterSend.current[dev.id] = Date.now();
         mqttClient.publish(`doorbell/cmd/${dev.hashedId}`, `CMD,SET_TYPEWRITER,${on ? 1 : 0}`, { qos: 1, retain: true });
       };

       const handleToggleTypewriter = async () => {
         if (!activeDevice) return;
         const next = !typewriterWanted;
         await updateDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'devices', activeDevice.id), { morseTypewriter: next });
         sendTypewriter(activeDevice, next);
       };

       useEffect(() => {
         if (!activeDevice || !arcadeOnline || typewriterReported === undefined) return;
         if (typewriterReported === typewriterWanted) return;
         if (Date.now() - (lastTypewriterSend.current[activeDevice.id] || 0) < 20000) return;
         sendTypewriter(activeDevice, typewriterWanted);
       }, [activeDevice?.id, arcadeOnline, typewriterReported, typewriterWanted]);

       const typewriterStatus =
         typewriterReported === undefined ? 'Applies the next time the device connects.'
         : typewriterReported === typewriterWanted ? (typewriterWanted ? 'Morse typewriter is on for this device.' : 'Morse typewriter is off for this device.')
         : 'Waiting for the device to pick this up.';

       // ---------- BETA FIRMWARE ----------
       const firmware = activeDevice ? deviceFirmware[activeDevice.id] : undefined;
       // What THIS Dot Dash says it holds, not what the fleet holds.
       const contactLimit = contactLimitFor(activeDevice, deviceContacts, deviceFirmware);
       const handleBetaUpdate = () => {
         if (!activeDevice || !mqttClient) return;
         const name = displayName(`${activeDevice.identity.name}${activeDevice.identity.pin}`);
         if (!window.confirm(`Install the latest beta firmware on ${name}'s Dot Dash? Someone will need to press ENTER on the device to start, and it should stay plugged in until it restarts.`)) return;
         mqttClient.publish(`doorbell/cmd/${activeDevice.hashedId}`, 'CMD,BETA_UPDATE', { qos: 1, retain: true });
         setBetaUpdate({ deviceId: activeDevice.id, fromBuild: firmware?.build || '',
           msg: childOnlineStatus?.[activeDevice.id]
             ? `Sent. Press ENTER on ${name}'s Dot Dash to start the update.`
             : `Sent. It will ask for ENTER the next time ${name}'s Dot Dash is online.` });
       };
       // The device restarts into the new build and reports it: that is the proof.
       useEffect(() => {
         if (!betaUpdate || !activeDevice || betaUpdate.deviceId !== activeDevice.id) return;
         if (firmware?.build && firmware.build !== betaUpdate.fromBuild) {
           setBetaUpdate({ ...betaUpdate, fromBuild: firmware.build, msg: `Updated. Now running the build from ${firmware.build}.` });
         }
       }, [firmware?.build]);

       const arcadeStatus =
         arcadeReported === undefined ? 'Applies the next time the device connects.'
         : arcadeReported === arcadeWanted ? (arcadeWanted ? 'Arcade is on for this device.' : 'Arcade is hidden on this device.')
         : 'Waiting for the device to pick this up.';

       const currentPhrases = activeDevice?.phrases?.length > 0 ? activeDevice.phrases : defaultPhrases;

       // Two sources, one list, and NEITHER holds a password. Firestore keeps the
       // SSIDs a parent manages; the device reports what it really has. The only
       // copy of a password lives on the device that needs it.
       //
       // Every row therefore carries the KEEP marker, which tells the device to
       // substitute its own stored password -- the same mechanism that has
       // always protected a network joined through the captive portal. A real
       // password appears in exactly one place: the row a parent has just typed,
       // in the moment they save it.
       //
       // Rows written before this change may still carry a password. It is used
       // if present, and dropped from Firestore on the next save.
       const WIFI_KEEP = String.fromCharCode(0x02);
       const savedNets = activeDevice?.wifiNets || [];
       const reported = (deviceWifi && activeDevice) ? (deviceWifi[activeDevice.id] || []) : [];
       const wifiNets = [
         ...savedNets.map(n => ({ ssid: n.ssid, pass: n.pass || WIFI_KEEP })),
         ...reported
           // A device that decoded a payload with the wrong key stored binary
           // as an SSID and reports it back. Echoing that into the next sync
           // would write it down again, so anything unprintable is dropped
           // here and disappears from the device on the next successful save.
           .filter(ssid => ssid && !/[\u0000-\u001f\u007f\ufffd]/.test(ssid))
           .filter(ssid => !savedNets.some(n => n.ssid === ssid))
           .map(ssid => ({ ssid, pass: WIFI_KEEP, fromDevice: true })),
       ];

       // The device republishes what it actually holds after every change, which
       // is the receipt that lets a password be thrown away. Until that arrives
       // the password has to stay, so this runs whenever the device's report
       // changes rather than only at save time.
       useEffect(() => {
         if (!activeDevice || !user) return;
         const held = savedNets.filter(n => n.pass);
         if (!held.length) return;
         if (!held.some(n => reported.includes(n.ssid))) return;
         const next = savedNets.map(n => (reported.includes(n.ssid) ? { ssid: n.ssid } : n));
         updateDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'devices', activeDevice.id), { wifiNets: next })
           .catch(() => {});
       }, [activeDevice?.id, JSON.stringify(reported), JSON.stringify(savedNets)]);

       // Saving writes Firestore first, then pushes to the device. Firestore is
       // the record a parent manages; the device copy is derived from it, so a
       // device that is offline picks the list up whenever it next connects.
       const saveWifiNets = async (nets) => {
         if (!activeDevice) return;
         setWifiSyncMsg('');
         // SSIDs only. A password would be the most sensitive thing in the
         // database and the device already has the one it needs, so there is
         // nothing to gain by keeping a second copy here.
         //
         // Rows the DEVICE reported are not persisted at all: they belong to the
         // device, which republishes them, and writing them here would turn a
         // network the parent never chose into one the app claims to manage.
         //
         // A password is kept ONLY until the device confirms it holds that
         // network. Dropping it any earlier loses it: an offline device may not
         // have received it yet, and the next save would send KEEP for a
         // network it never got, leaving it with a blank password and no way
         // back but the captive portal.
         const persist = nets.filter(n => !n.fromDevice).map(n => {
           const real = n.pass && n.pass !== WIFI_KEEP;
           return (real && !reported.includes(n.ssid)) ? { ssid: n.ssid, pass: n.pass } : { ssid: n.ssid };
         });
         await updateDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'devices', activeDevice.id), { wifiNets: persist });
         try {
           const myID = `${activeDevice.identity.name}${activeDevice.identity.pin}`;
           // A row with no password of its own sends KEEP, and the device fills
           // in what it already holds. Only a password typed in this session
           // travels as itself.
           // KEEP means "we do not hold a password for this row"; an empty
           // string means "this network has no password". Testing truthiness
           // conflated the two and sent KEEP for an open network, which the
           // device cannot resolve and now drops.
           const plain = nets.flatMap(n => [n.ssid,
             (n.pass === undefined || n.pass === null) ? WIFI_KEEP : n.pass]).join(WIFI_US);
           const payload = wifiObfuscate(plain, myID);
           mqttClient.publish(`doorbell/cmd/${activeDevice.hashedId}`, `CMD,SYNC_WIFI,${payload}`, { qos: 1, retain: true });
           setWifiSyncMsg(childOnlineStatus?.[activeDevice.id]
             ? 'Sent to the device.'
             : 'Saved. It will load the next time the device is online.');
         } catch (e) {
           setWifiSyncMsg('Saved, but could not reach the device.');
         }
       };

       const handleAddWifi = async () => {
         const ssid = newSsid.trim();
         if (!ssid) return;
         if (wifiNets.length >= 5) return;
         if (wifiNets.some(n => n.ssid === ssid)) return setWifiSyncMsg('That network is already saved.');
         const pass = newWifiPass;
         await saveWifiNets([...wifiNets, { ssid, pass }]);
         setNewSsid(''); setNewWifiPass(''); setShowNewPass(false);
         // A saved network only reaches a device that is ONLINE to be told about
         // it -- useless when the point was to get a disconnected device back.
         // So ask which one this is; the app can walk the device onto it now.
         if (isNativeApp()) setWifiWhen({ ssid, pass });
       };

       const handleRemoveWifi = async (ssid) => {
         // A network the DEVICE reports is one it actually holds -- possibly the
         // one it is connected through right now. Removing it here tells the
         // device to forget it, and if nothing else in the list works, the only
         // way back is the Wi-Fi portal on the device itself. Worth a sentence
         // of warning rather than the same bland confirm as any other row.
         const heldByDevice = reported.includes(ssid);
         const prompt = heldByDevice
           ? `"${ssid}" is saved on the device, and may be the network it is using right now.\n\n`
             + `Removing it here tells the device to forget it. If it cannot reach any of the other saved networks, `
             + `it will need setting up again through its own Wi-Fi portal.\n\nRemove it anyway?`
           : `Remove "${ssid}" from this device?`;
         if (!window.confirm(prompt)) return;
         await saveWifiNets(wifiNets.filter(n => n.ssid !== ssid));
       };

       // ---------- ACCOUNT DELETION ----------
       // Required by App Store guideline 5.1.1(v): an app that creates accounts
       // must let people delete them from inside it.
       //
       // Deletes in a deliberate ORDER. Firestore data goes first, while the
       // user is still authenticated -- once the auth account is gone the
       // security rules reject their own writes and the data is orphaned with
       // no way to reach it. The auth account is destroyed last.
       //
       // Devices are unpaired before anything else. A device whose records
       // vanish but which was never told keeps its name and PIN, so friends'
       // devices carry on publishing to an identity nobody is listening on and
       // the messages just disappear -- the same failure unlinking was written
       // to avoid.
       const [deleting, setDeleting] = useState('');

       const deleteAllIn = async (path) => {
         const snap = await getDocs(collection(db, path));
         // Firestore caps a batch at 500 writes.
         for (let i = 0; i < snap.docs.length; i += 400) {
           const batch = writeBatch(db);
           snap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
           await batch.commit();
         }
         return snap.size;
       };

       // A publish the broker has confirmed receiving (or false after a timeout).
       // UNPAIR goes out this way. One still in flight when the connection drops
       // is resent when it comes back, and a copy that lands after the device has
       // already unpaired is never cleared -- a nameless device no longer listens
       // on that ID -- so it would sit there and wipe the next device paired under
       // the same child ID. (Firmware now clears the slot at pairing too; this
       // keeps older firmware safe.)
       const publishConfirmed = (topic, payload, opts, ms = 5000) => new Promise((resolve) => {
         if (!mqttClient || typeof mqttClient.publish !== 'function') return resolve(false);
         const timer = setTimeout(() => resolve(false), ms);
         try {
           mqttClient.publish(topic, payload, opts, (err) => { clearTimeout(timer); resolve(!err); });
         } catch (e) { clearTimeout(timer); resolve(false); }
       });

       const handleDeleteAccount = async () => {
         if (!window.confirm(
           "Delete your account?\n\n" +
           "This releases every Dot Dash you have linked, erases your message history, and " +
           "removes your base call sign. It cannot be undone."
         )) return;
         const typed = window.prompt('This is permanent.\n\nType DELETE to confirm:');
         if (typed !== 'DELETE') return;

         const base = `artifacts/${appId}/users/${user.uid}`;
         try {
           // 1. Release the hardware while we still know each device's hash.
           setDeleting('Releasing your Dot Dashes...');
           // Each device's own broker key goes too, exactly as Unlink does it.
           // Left behind, the key stayed locked to the deleted account: the device
           // makes a new one after unpairing, and the server refused it
           // ("already enrolled") for whoever paired the device next, until the
           // orphan sweep caught up hours later. Asked for first, while the device
           // records still prove ownership; the server finishes them in seconds.
           const keyResets = Promise.all(devices.filter(d => d.mqttKey)
             .map(d => requestKeyReset(d, 8000).catch(() => false)));
           for (const d of devices) {
             try {
               await publishConfirmed(`doorbell/cmd/${d.hashedId}`, 'CMD,UNPAIR', { qos: 1, retain: true });
               // Drop this device's retained alerts too, or they outlive the account.
               ['battery', 'wifi', 'seen', 'find'].forEach(k =>
                 mqttClient?.publish(`doorbell/monitor/${d.hashedId}/${k}`, '', { retain: true }));
             } catch (e) {}
           }
           await keyResets;
           for (const d of devices) {
             try { await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'identities', d.hashedId)); } catch (e) {}
           }

           // Phone contacts live on the SMS bridge, not here: ask it to delete
           // each one (numbers included) while this account can still prove it
           // owns them. The bridge's sweep would catch them within hours once
           // the devices are gone, but "delete my account" should mean now.
           setDeleting('Removing phone contacts...');
           try {
             const r = await smsApi(user, 'GET');
             for (const c of (r.ok && r.body.contacts) || []) await smsApi(user, 'DELETE', `/${c.id}`);
           } catch (e) {}

           setDeleting('Erasing your data...');
           await deleteAllIn(`${base}/devices`);
           await deleteAllIn(`${base}/messages`);
           await deleteAllIn(`${base}/monitor`);
           await deleteAllIn(`${base}/pushTokens`);
           await deleteAllIn(`${base}/state`);
           try { await deleteDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'parent')); } catch (e) {}
           if (parentProfile?.virtualId) {
             try {
               const pHash = await hashId(parentProfile.virtualId);
               await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'identities', pHash));
             } catch (e) {}
           }

           // 2. The account itself, last.
           setDeleting('Closing your account...');
           try {
             await deleteUser(auth.currentUser);
           } catch (e) {
             // Firebase refuses to delete an account authenticated a while ago.
             // Asking for the password here is the standard remedy -- and it is
             // a reasonable thing to require before destroying an account.
             if (e.code === 'auth/requires-recent-login') {
               const pw = window.prompt('For security, please re-enter your password to finish deleting your account:');
               if (!pw) { setDeleting(''); return alert('Account not deleted. Your data has been removed; sign in again to finish.'); }
               const cred = EmailAuthProvider.credential(auth.currentUser.email, pw);
               await reauthenticateWithCredential(auth.currentUser, cred);
               await deleteUser(auth.currentUser);
             } else {
               throw e;
             }
           }

           try { localStorage.removeItem('dotdash_messages'); } catch (e) {}
           try { localStorage.removeItem('dotdash_monitor'); } catch (e) {}
           try { localStorage.removeItem(PUSH_ID_KEY); } catch (e) {}
           setDeleting('');
           alert('Your account has been deleted.');
         } catch (e) {
           setDeleting('');
           alert(`Could not finish deleting your account: ${e.message}`);
         }
       };

       const handleLogout = () => { if(window.confirm("Are you sure you want to log out?")) signOut(auth); };

       // Background notifications. The toggle is the only way in, because iOS
       // only grants permission from inside a tap handler -- asking on load
       // fails silently, with no prompt and no error.
       const [pushOn, setPushOn] = useState(false);
       const [pushState, setPushState] = useState({ busy: false, msg: '' });

       useEffect(() => {
         let alive = true;
         ensureNativePush(user?.uid)
           .then(() => webPushState(user?.uid))
           .then((on) => { if (alive) setPushOn(on); });
         return () => { alive = false; };
       }, [user]);

       const handleTogglePush = async () => {
         setPushState({ busy: true, msg: '' });
         try {
           if (pushOn) {
             const r = await disableWebPush(user?.uid);
             // Remembered, or the app would turn them back on at the next launch.
             try { localStorage.setItem(pushOffKey(user?.uid), '1'); } catch (e) {}
             setPushOn(false);
             setPushState({ busy: false, msg: r.reason });
           } else {
             const r = await enableWebPush(user?.uid);
             if (r.ok) { try { localStorage.removeItem(pushOffKey(user?.uid)); } catch (e) {} }
             setPushOn(!!r.ok);
             setPushState({ busy: false, msg: r.reason });
           }
         } catch (e) {
           setPushState({ busy: false, msg: `Could not change notifications: ${e.message}` });
         }
       };

       // ---------- DEVICE KEY RESET ----------
       // A device with its own broker key can be locked out of it: storage wiped,
       // or a child re-paired onto new hardware under the same name and PIN. The
       // server only ever issues a device's first key (bridge/enroll.mjs), so the
       // way back is a parent reset. The request is written under this account,
       // which the database rules restrict to its owner; the enrollment service
       // deletes the key and then the request. Once the request is gone the
       // device is told to enroll again straight away.
       const requestKeyReset = async (dev, waitMs) => {
         const ref = doc(db, 'artifacts', appId, 'users', user.uid, 'keyResets', dev.id);
         await setDoc(ref, { hashedId: dev.hashedId, requestedAt: Date.now() });
         for (let waited = 0; waited < waitMs; waited += 1000) {
           await new Promise((r) => setTimeout(r, 1000));
           if (!(await getDoc(ref)).exists()) return true;
         }
         return false;
       };

       const handleResetKey = async () => {
         if (!activeDevice) return;
         const name = displayName(`${activeDevice.identity.name}${activeDevice.identity.pin}`);
         if (!window.confirm(`Reset ${name}'s private connection? The device will set up a new one by itself within a minute. Messages keep working the whole time.`)) return;
         setKeyReset({ busy: true, msg: 'Resetting…' });
         try {
           const done = await requestKeyReset(activeDevice, 20000);
           if (!done) return setKeyReset({ busy: false, msg: 'The reset is queued, but the server has not confirmed it yet. Check back in a few minutes.' });
           try { mqttClient.publish(`doorbell/cmd/${activeDevice.hashedId}`, 'CMD,REENROLL', { qos: 1, retain: true }); } catch (e) {}
           setKeyReset({ busy: false, msg: `Reset. ${name}'s Dot Dash will set up a new private connection in a moment.` });
         } catch (e) {
           setKeyReset({ busy: false, msg: `Could not reset: ${e.message}` });
         }
       };

       // Release a device from this account: tell it, drop its alerts and key, and
       // free its child ID. Unlink (code from the device's screen) and "Remove it
       // without replacing" (a device that cannot be switched on) both end here.
       const releaseDevice = async (dev) => {
         // Tell the device first, and while we still hold its hash. Removing
         // the records alone left it believing it was still paired: it kept the
         // name and PIN, so every friend's device carried on publishing to an
         // identity nobody was listening on any more, and messages vanished
         // silently. Retained so a device that is switched off is released the
         // next time it connects rather than being orphaned for good.
         await publishConfirmed(`doorbell/cmd/${dev.hashedId}`, 'CMD,UNPAIR', { qos: 1, retain: true });
         // Drop any retained low-battery alert too. The device clears its own
         // once it is charging, but an unlinked one re-pairs under a new hash
         // and never returns to this topic -- so without this the flag would
         // sit on the broker for good.
         try { ['battery', 'seen', 'find'].forEach(k =>
           mqttClient.publish(`doorbell/monitor/${dev.hashedId}/${k}`, "", { retain: true })); } catch(e){}
         // Remove its broker key while the device record still proves this
         // account owns it. Briefly waited on, not required: if the server is
         // slow the orphan sweep removes the key within hours anyway.
         if (dev.mqttKey) { try { await requestKeyReset(dev, 8000); } catch(e){} }
         await deleteDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'devices', dev.id));
         try { await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'identities', dev.hashedId)); } catch(e){}
       };

       const handleUnlink = async () => {
         if (unlinkCode.toUpperCase() !== activeDevice.pairingCode) return alert("Incorrect link code.");
         if (window.confirm("Are you sure you want to unlink this device from your account?")) {
            await releaseDevice(activeDevice);
            setUnlinkMode(false);
         }
       };

       // ---------- DEVICE WON'T TURN ON ----------
       // Release it without the on-screen code, or move its child ID -- friends,
       // quick messages, settings -- onto new hardware.
       const [brokenStep, setBrokenStep] = useState(null);     // null | 'remove' | 'replace'
       const [brokenConfirm, setBrokenConfirm] = useState('');
       const [replaceCode, setReplaceCode] = useState('');
       const [brokenStatus, setBrokenStatus] = useState({ busy: false, msg: '', error: false });

       const closeBroken = () => {
         setBrokenMode(false); setBrokenStep(null); setBrokenConfirm(''); setReplaceCode('');
         setBrokenStatus({ busy: false, msg: '', error: false });
       };

       const handleRemoveBroken = async () => {
         const dev = activeDevice;
         const childId = `${dev.identity.name}${dev.identity.pin}`;
         if (brokenConfirm.trim().toUpperCase() !== childId.toUpperCase()) {
           return setBrokenStatus({ busy: false, msg: `Type ${childId} to confirm.`, error: true });
         }
         setBrokenStatus({ busy: true, msg: 'Removing…', error: false });
         try {
           // The unpair is still left waiting for it: if this device ever powers
           // back on, it lets go of the child ID by itself.
           await releaseDevice(dev);
           closeBroken();
         } catch (e) {
           setBrokenStatus({ busy: false, msg: `Could not remove it: ${e.message}`, error: true });
         }
       };

       // Waits for ONE live message on a topic this app already hears (resolves
       // false on timeout; the returned promise has .cancel() to give up early).
       // Retained deliveries are ignored: the app re-subscribes whenever its device
       // list changes, and every re-subscribe replays the retained value -- the
       // OLD device's ONLINE, or its last PTS -- which is not news about now.
       // `subscribe` is only for a topic whose filter the app already holds
       // (presence), so asking again is a no-op rather than a second feed. Nothing
       // is unsubscribed afterwards: the app's own presence tracking needs it.
       const listenLive = (topic, test, ms, subscribe = false) => {
         let cancel = () => {};
         const p = new Promise((resolve) => {
           if (!mqttClient || typeof mqttClient.on !== 'function') return resolve(false);
           const onMsg = (t, m, packet) => {
             if (t === topic && !packet?.retain && test(m.toString())) finish(true);
           };
           const timer = setTimeout(() => finish(false), ms);
           function finish(ok) { clearTimeout(timer); mqttClient.removeListener('message', onMsg); resolve(ok); }
           cancel = () => finish(false);
           mqttClient.on('message', onMsg);
           if (subscribe) { try { mqttClient.subscribe(topic, { qos: 1 }); } catch (e) {} }
         });
         p.cancel = () => cancel();
         return p;
       };

       // The device announcing itself. Only a LIVE ONLINE counts, so call this
       // after the old device has been released: the presence topic is shared by
       // both devices (it is keyed on the child's hash, which a transfer does not
       // change), and a retained ONLINE left by the old one would pass for the
       // new one coming up.
       const waitForOnline = (hash, ms) =>
         listenLive(`doorbell/presence/${hash}`, (m) => m === 'ONLINE', ms, true);

       const handleReplace = async () => {
         const old = activeDevice;
         const code = replaceCode.trim().toUpperCase();
         const say = (msg) => setBrokenStatus({ busy: true, msg, error: false });
         if (!/^[0-9A-F]{6}$/.test(code)) return setBrokenStatus({ busy: false, msg: 'The link code is 6 characters, shown under TOOLS > LINK CODE (PAIRING on older Dot Dashes) on the new Dot Dash.', error: true });
         if (code === String(old.pairingCode || '').toUpperCase()) return setBrokenStatus({ busy: false, msg: "That's the code of the device being replaced. Enter the new device's code.", error: true });
         if (!mqttClient?.connected) return setBrokenStatus({ busy: false, msg: 'Not connected. Check your internet connection and try again.', error: true });

         const { identity, hashedId } = old;
         const slot = `doorbell/cmd/${hashedId}`;
         const childName = displayName(`${identity.name}${identity.pin}`);
         // Read now: the old record is deleted below, and the new device's first
         // report (zero) would overwrite the figure kept on the new one.
         const points = devicePoints[old.id] ?? old.points;      // undefined = never reported
         try {
           // 1. Let the old device go FIRST. A transfer keeps the child's name and
           //    PIN, so the hash -- and every topic under it -- is the same for both
           //    devices. While the old one is still linked it also answers to that
           //    identity: it consumes the commands sent below (a device clears the
           //    retained command the moment it takes it) and banks the points.
           //
           //    UNPAIR is retained so a device that is awake takes it at once. The
           //    receipt is the device's presence going OFFLINE: it wipes itself and
           //    restarts, and the broker publishes its last will when the
           //    connection dies (up to ~25 s). The proper receipt -- the device
           //    clearing doorbell/cmd/<hash> -- is not one this app can see: both
           //    of its logins may only WRITE that topic. A device that is switched
           //    off or asleep cannot answer, so a device the app already shows as
           //    offline is given only a short wait, and none of this blocks the
           //    transfer.
           say('Releasing the old Dot Dash…');
           const seenOnline = childOnlineStatus?.[old.id];
           const gone = listenLive(`doorbell/presence/${hashedId}`, (m) => m === 'OFFLINE',
                                   seenOnline === false ? 8000 : 40000, true);
           const asked = await publishConfirmed(slot, 'CMD,UNPAIR', { qos: 1, retain: true });
           if (!asked) gone.cancel();
           const released = asked && await gone;

           // Whatever the outcome, take the UNPAIR off the slot before the new
           // device exists. It wipes whichever device finds it there, and the new
           // one subscribes to this same slot as soon as it restarts. (Current
           // firmware also clears the slot when it is claimed; this does not rely
           // on that.) Waited for: the CLAIM must land after it.
           await publishConfirmed(slot, '', { qos: 1, retain: true });

           // The old device's broker key next -- after UNPAIR, because deleting it
           // would drop the very connection UNPAIR needs. The key is registered
           // under the child's hash, which does not change, so while it exists the
           // new device's enrollment is refused ("already enrolled") and it stays
           // on the shared login. The identity record is NOT deleted, unlike
           // Unlink: the new device needs it.
           if (old.mqttKey) {
             say('Removing the old Dot Dash\'s private connection…');
             await requestKeyReset(old, 10000).catch(() => false);
           }

           // 2. Claim the new device under the same child ID.
           say('Linking the new Dot Dash…');
           const replyTopic = `doorbell/pairing/reply/${code}`;
           const reply = await new Promise((resolve) => {
             const onMsg = (t, m) => {
               if (t !== replyTopic) return;
               const parts = m.toString().split(',');
               if (parts.length >= 3) finish(parts[0]);        // a Wi-Fi check's PONG has one part
             };
             const timer = setTimeout(() => finish(null), 20000);
             function finish(v) { clearTimeout(timer); mqttClient.removeListener('message', onMsg); mqttClient.unsubscribe(replyTopic); resolve(v); }
             mqttClient.on('message', onMsg);
             mqttClient.subscribe(replyTopic);
             mqttClient.publish(`doorbell/pairing/${code}`, `CLAIM,${parentProfile?.virtualId || 'PENDING'},${identity.name},${identity.pin}`);
           });
           if (!reply) {
             return setBrokenStatus({
               busy: false, error: true,
               msg: "The new Dot Dash didn't answer. Make sure it is on, connected to Wi-Fi, and showing TOOLS > LINK CODE (PAIRING on older Dot Dashes), then try again."
                 + (released ? ` ${childName}'s old Dot Dash has already been released, so this is safe to retry.` : ''),
             });
           }
           const mac = reply.replace(/:/g, '').toUpperCase();
           // Listening from here: the new device restarts after this reply, and
           // its ONLINE is the cue to send it things.
           const online = waitForOnline(hashedId, 90000);

           // 3. The new record carries everything that belongs to the child --
           //    friends, quick messages, Arcade and Dot Dash Mode -- and nothing
           //    that belonged to the old hardware: its key, its code, its Wi-Fi
           //    list (passwords are never stored; the new device keeps its own).
           //    The shared retained Monitor topics are left alone: they are the
           //    new device's now.
           const { id: _id, mqttKey: _k, pairingCode: _c, wifiNets: _w, ...carried } = old;
           await setDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'devices', mac), { ...carried, pairingCode: code });
           if (mac !== old.id) await deleteDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'devices', old.id));
           setActiveChildId(mac);

           // 4. Friends, quick messages, points -- in that order, to the new
           //    device and only once it is back. The command slot holds one
           //    message: sent to a device that is not listening, each overwrites
           //    the last. To one that is, each is delivered at once and in order.
           //    No receipt exists for the first two (the device clears the slot as
           //    it takes each, which this app cannot watch), but the device
           //    answers SET_POINTS with its new total on its Monitor topic. It
           //    handles commands one at a time, so that answer also shows the
           //    two before it were taken. If it does not come the lot is sent
           //    again -- every command is absolute, so a repeat does no harm.
           say('Waiting for the new Dot Dash to restart…');
           const isOnline = await online;
           const friends = friendsInOrder(old, parentProfile?.virtualId);
           const phrases = old.phrases?.length ? old.phrases : defaultPhrases;
           const pointsKnown = Number.isFinite(points);
           let listsSent = false, pointsLanded = false;
           const pause = (ms) => new Promise((r) => setTimeout(r, ms));
           if (isOnline) {
             for (let attempt = 0; attempt < 3 && !pointsLanded; attempt++) {
               say(attempt ? 'Sending again…' : 'Sending friends and quick messages…');
               await publishConfirmed(slot, `CMD,SYNC_FRIENDS,${friends.join('|')}`, { qos: 1, retain: true });
               await pause(1500);
               await publishConfirmed(slot, `CMD,SYNC_PHRASES,${phrases.join('|')}`, { qos: 1, retain: true });
               listsSent = true;
               if (!pointsKnown) break;                 // nothing to wait for
               await pause(1500);
               say('Moving points across…');
               const echo = listenLive(`doorbell/monitor/${hashedId}/points`, (m) => m === `PTS,${points}`, 12000);
               await publishConfirmed(slot, `CMD,SET_POINTS,${points}`, { qos: 1, retain: true });
               pointsLanded = await echo;
             }
           } else if (pointsKnown) {
             // Not back yet. Only the last command sent survives, so send the one
             // that cannot be redone from the app (contacts and quick messages can).
             await publishConfirmed(slot, `CMD,SET_POINTS,${points}`, { qos: 1, retain: true });
           }

           const pointsNote = !pointsKnown
             ? ' No points total was on record for the old Dot Dash, so no points moved.'
             : points === 0
               ? ' It had 0 points, so none moved.'
               : pointsLanded
                 ? ` ${points} points moved across.`
                 : isOnline
                   ? ` The new Dot Dash has not confirmed the ${points} points yet. Check the points total in Settings in a few minutes.`
                   : ` Its ${points} points are waiting for it.`;
           const oldNote = released ? '' :
             ` The old Dot Dash could not be reached, so it is still linked to ${childName}. Unlink or reset it by hand the next time it is switched on, or it will keep answering to ${childName} and receive their messages.`;
           const body = isOnline
             ? `Done. ${childName} is on the new Dot Dash${listsSent ? ' with its friends and quick messages' : ''}.${pointsNote}`
             : `Linked, but the new Dot Dash hasn't come back online yet. Leave it on.${pointsNote} Once it is on, drag any friend in the Friends list and edit any quick message to send them to it again.`;
           // Red (error) when something still needs doing by hand.
           setBrokenStatus({
             busy: false, done: true,
             error: !released || (isOnline && pointsKnown && !pointsLanded),
             msg: body + oldNote,
           });
         } catch (e) {
           setBrokenStatus({ busy: false, error: true, msg: `Could not replace it: ${e.message}` });
         }
       };

       // Every change to either list -- add, remove, reorder -- is saved and sent
       // to the device whole, in order: the device shows them in the order sent.
       const saveFriends = async (list) => {
         await updateDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'devices', activeDevice.id), { friends: list });
         mqttClient.publish(`doorbell/cmd/${activeDevice.hashedId}`, `CMD,SYNC_FRIENDS,${list.join('|')}`, {qos: 1, retain: true});
       };
       const savePhrases = async (list) => {
         await updateDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'devices', activeDevice.id), { phrases: list });
         mqttClient.publish(`doorbell/cmd/${activeDevice.hashedId}`, `CMD,SYNC_PHRASES,${list.join('|')}`, {qos: 1, retain: true});
       };

       const handleAddFriend = async () => {
         if (!newFriendId.trim()) return;
         const fId = newFriendId.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
         const current = friendsInOrder(activeDevice, parentProfile.virtualId);
         if (!current.includes(fId)) {
             if (contactLimit == null && current.length >= CONTACTS_FLOOR) return alert(CONTACTS_CHECKING);
             if (contactLimit != null && current.length >= contactLimit) return alert(`This Dot Dash holds ${contactLimit} friends. Remove one to add another.`);
             await saveFriends([fId, ...current]);        // newest at the top
         }
         setNewFriendId('');
       };

       const handleRemoveFriend = async (fIdToRemove) => {
         if (fIdToRemove === parentProfile.virtualId) return; 
         // The list may not have loaded yet (it loads when this panel opens);
         // fetch it rather than leave a removed contact's number on the bridge.
         const list = smsContacts || await loadSmsContacts() || [];
         const phone = list.find(c => c.deviceId === activeDevice.id && c.virtualId === fIdToRemove);
         if (phone) {
           const question = phone.channel === 'web'
             ? `Remove ${phone.contactName} from this Dot Dash? Their link stops working and the chat is deleted.`
             : `Remove ${phone.contactName} (${phone.hint}) from this device? Their number is deleted, and messages from them stop reaching ${deviceName}.`;
           if (!window.confirm(question)) return;
           // The bridge first: once it forgets the number nothing more is sent
           // either way, even if taking the friend off the device fails.
           const r = await smsApi(user, 'DELETE', `/${phone.id}`);
           if (!r.ok && r.status !== 404) return alert(smsError(r));
           setSmsContacts(list => (list || []).filter(c => c.id !== phone.id));
         } else if (!window.confirm(`Remove ${fIdToRemove} from friends?`)) return;
         await saveFriends(friendsInOrder(activeDevice, parentProfile.virtualId).filter(f => f !== fIdToRemove));
       };

       // ---------- PHONE CONTACTS ----------
       const loadSmsContacts = async () => {
         const r = await smsApi(user, 'GET');
         if (!r.ok) return null;
         setSmsContacts(r.body.contacts || []);
         return r.body.contacts || [];
       };
       const smsByFriend = SHOW_BRIDGE_CONTACTS
         ? Object.fromEntries((smsContacts || [])
             .filter(c => c.deviceId === activeDevice?.id && (c.channel === 'web' ? SHOW_LINK_CONTACTS : SHOW_PHONE_CONTACTS))
             .map(c => [c.virtualId, c]))
         : {};
       const deviceName = activeDevice ? titleCaseName(activeDevice.identity?.name) : 'this device';

       // Loaded when the friends list opens; while anyone has yet to send START,
       // checked again every 20 seconds so "waiting" turns into
       // "connected" without the parent having to do anything.
       const anyPending = (smsContacts || []).some(c => c.status === 'pending');
       useEffect(() => {
         if (!SHOW_BRIDGE_CONTACTS) return;
         if (!openFriends) return;
         loadSmsContacts();
         if (!anyPending) return;
         const t = setInterval(loadSmsContacts, 20000);
         return () => clearInterval(t);
       }, [openFriends, anyPending]);  // eslint-disable-line

       const handleAddPhone = async () => {
         const current = friendsInOrder(activeDevice, parentProfile.virtualId);
         if (contactLimit == null && current.length >= CONTACTS_FLOOR) return setPhoneForm(f => ({ ...f, error: CONTACTS_CHECKING }));
        if (contactLimit != null && current.length >= contactLimit) return setPhoneForm(f => ({ ...f, error: `This Dot Dash holds ${contactLimit} friends. Remove one to add another.` }));
         setPhoneForm(f => ({ ...f, busy: true, error: '' }));
         const r = await smsApi(user, 'POST', '', { deviceId: activeDevice.id, phone: phoneForm.phone, contactName: phoneForm.name });
         if (!r.ok) return setPhoneForm(f => ({ ...f, busy: false, error: smsError(r) }));
         const c = r.body.contact;
         setSmsContacts(list => [...(list || []).filter(x => x.id !== c.id), c]);
         // Onto the device like any friend. If this fails the contact still
         // exists on the bridge; adding the same number again says so, and the
         // friend list can be re-sent by dragging any friend.
         await saveFriends([c.virtualId, ...current.filter(f => f !== c.virtualId)]);
         setPhoneForm(null);
         // Dot Dash never messages them first: the contact opts in by sending
         // START themselves, so the parent passes the invite on from their own
         // phone (handleShareInvite).
         setInviteFor(c);
         setInviteCopied(false);
         setSmsNote(`Now send ${c.contactName} the invite from your phone. Once they send START to ${formatPhone(c.poolNumber)}, they and ${deviceName} can message each other.`);
       };

       // The invite goes from the PARENT's own phone -- their Messages, WhatsApp,
       // whatever the share sheet offers -- never from Dot Dash's number. That
       // keeps the contact's opt-in their own (they still send START themselves,
       // which is what the Twilio verification describes), it arrives from
       // someone they know, and a mistyped number in the app messages nobody.
       // The link opens start.html, which opens the contact's Messages with
       // START typed to the right number.
       // A web-link invite is just the link: it opens the chat page (which offers
       // SMS notifications first), or the Dot Dash app's Connect mode if the
       // person already has the app.
       const inviteText = (c) => c.channel === 'web'
         ? (() => {
             // The Dot Dash user the contact will message: the active device's
             // call sign without its PIN (contacts listed are the active device's).
             const user = activeDevice?.identity ? displayName(`${activeDevice.identity.name}${activeDevice.identity.pin}`) : c.displayName;
             return `Hi ${c.contactName}! ${user} added you as a contact on Dot Dash. Tap this link to start messaging: ${c.link}`;
           })()
         : `Hi ${c.contactName}! I added you as a contact on ${c.displayName}. To start messaging, send START to ${formatPhone(c.poolNumber)}, or tap here: https://app.dotdashdevice.com/start.html?n=${String(c.poolNumber).replace(/\D/g, '')}`;

       // ---------- LINK CONTACTS ----------
       // The link is shown once: the bridge keeps only its hash, so a lost or
       // unopened link is replaced with a new one (the old one dies), never re-sent.
       const linkNote = (c) => `Now send ${c.contactName} their link from your phone. It opens a chat with ${deviceName}, and works on one device only.`;

       const handleAddLink = async () => {
         const current = friendsInOrder(activeDevice, parentProfile.virtualId);
         if (contactLimit == null && current.length >= CONTACTS_FLOOR) return setLinkForm(f => ({ ...f, error: CONTACTS_CHECKING }));
        if (contactLimit != null && current.length >= contactLimit) return setLinkForm(f => ({ ...f, error: `This Dot Dash holds ${contactLimit} friends. Remove one to add another.` }));
         setLinkForm(f => ({ ...f, busy: true, error: '' }));
         const r = await smsApi(user, 'POST', '', { deviceId: activeDevice.id, contactName: linkForm.name, channel: 'web' });
         if (!r.ok) return setLinkForm(f => ({ ...f, busy: false, error: smsError(r) }));
         const c = { ...r.body.contact, link: r.body.link };
         setSmsContacts(list => [...(list || []).filter(x => x.id !== c.id), c]);
         await saveFriends([c.virtualId, ...current.filter(f => f !== c.virtualId)]);
         setLinkForm(null);
         setInviteFor(c);
         setInviteCopied(false);
         setSmsNote(linkNote(c));
       };

       const handleNewLink = async (c) => {
         if (c.status === 'active' && !window.confirm(`Send ${c.contactName} a new link? The device they're using now is disconnected, and their chat history is cleared.`)) return;
         const r = await smsApi(user, 'POST', `/${c.id}/link`);
         if (!r.ok) return alert(smsError(r));
         const c2 = { ...r.body.contact, link: r.body.link };
         setSmsContacts(list => (list || []).map(x => (x.id === c2.id ? c2 : x)));
         setInviteFor(c2);
         setInviteCopied(false);
         setSmsNote(linkNote(c2));
       };

       const handleShareInvite = async (c) => {
         const text = inviteText(c);
         // In the iOS app the web view's share support can't be relied on, so
         // the native share sheet goes through Capacitor.
         if (isNativeApp()) {
           try { await NativeShare.share({ text, dialogTitle: `Send ${c.contactName} the link` }); return; }
           catch (e) { if (/cancel/i.test(e?.message || '')) return; }
         }
         if (navigator.share) {
           try { await navigator.share({ text }); return; }
           catch (e) { if (e?.name === 'AbortError') return; }   // cancelled: nothing more to do
         }
         // No share sheet: open Messages with the invite written, recipient left
         // for the parent to pick. iOS separates the body with '&', others '?'.
         const ua = navigator.userAgent;
         const ios = !/Android/i.test(ua) && (/iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
         window.location.href = `sms:${ios ? '&' : '?'}body=${encodeURIComponent(text)}`;
       };

       const handleCopyInvite = async (c) => {
         try { await navigator.clipboard.writeText(inviteText(c)); setInviteFor(c); setInviteCopied(true); }
         catch (e) { window.prompt('Copy this invite:', inviteText(c)); }
       };

       // ---- Find My Dot Dash ----
       // The device is asleep when it is lost, so this cannot be instant. What it
       // CAN do is say how long the wait is, using the check-in the device reports
       // for itself -- see deviceSeen.
       const findSeen = activeDevice ? deviceSeen[activeDevice.id] : null;
       const findRinging = activeDevice ? !!deviceFinding[activeDevice.id] : false;
       const findWaiting = activeDevice ? !!findAsked[activeDevice.id] : false;

       // A duration, no preposition, so the sentences below can each supply their
       // own. "in in about nine minutes" is what happens when they cannot.
       const sinceText = (secs) => {
         const m = Math.max(0, Math.round((Date.now() / 1000 - secs) / 60));
         if (m < 1) return 'less than a minute';
         if (m === 1) return 'a minute';
         if (m < 60) return `${m} minutes`;
         const h = Math.round(m / 60);
         return h === 1 ? 'an hour' : `${h} hours`;
       };

       const findHint = () => {
         if (!activeDevice) return '';
         if (findRinging) return 'Your Dot Dash is ringing. It stops when you press any button on it, or tap Stop.';
         // Firmware older than Find My never reports a check-in.
         if (!findSeen) return 'Update this Dot Dash to see when it last checked in.';
         const nowS = Date.now() / 1000;
         if (nowS > findSeen.next + 300) {
           return `It hasn't checked in for ${sinceText(findSeen.at)}, so it may be out of Wi-Fi range or its battery may be flat. `
                + (findWaiting ? 'The request is saved and rings it the moment it reappears.'
                               : 'Finding it will still work the moment it reappears.');
         }
         const waitMin = Math.max(0, Math.ceil((findSeen.next - nowS) / 60));
         const overnight = waitMin > 90;   // nothing in the daytime schedule is that far off
         const when = waitMin <= 1 ? 'any moment now'
           : overnight ? `in about ${Math.round(waitMin / 60)} hours`
           : `in about ${waitMin} minutes`;
         const tail = overnight ? ' — it stops checking in overnight' : '';
         return findWaiting
           ? `Saved. It rings the moment it checks in, expected ${when}${tail}.`
           : `Last checked in ${sinceText(findSeen.at)} ago. It would hear this ${when}${tail}.`;
       };

       const handleFind = () => {
         if (!mqttClient || !activeDevice) return;
         mqttClient.publish(`doorbell/cmd/${activeDevice.hashedId}`, 'CMD,FIND', { qos: 1, retain: true });
         setFindAsked(prev => ({ ...prev, [activeDevice.id]: true }));
       };

       const handleFindStop = () => {
         if (!mqttClient || !activeDevice) return;
         // Replaces the retained FIND in the same slot, so a device that has not
         // woken yet finds the cancellation instead of the request.
         mqttClient.publish(`doorbell/cmd/${activeDevice.hashedId}`, 'CMD,FIND_STOP', { qos: 1, retain: true });
         setFindAsked(prev => ({ ...prev, [activeDevice.id]: false }));
         setDeviceFinding(prev => ({ ...prev, [activeDevice.id]: false }));
       };

       const handleAddPhrase = async () => {
         if (!newPhrase.trim()) return;
         const p = wireSafe(newPhrase).trim().toUpperCase();
         if (!currentPhrases.includes(p)) {
             if (currentPhrases.length >= MAX_PHRASES) return alert(`Maximum of ${MAX_PHRASES} phrases allowed.`);
             await savePhrases([p, ...currentPhrases]);    // newest at the top
         }
         setNewPhrase('');
       };

       const handleRemovePhrase = async (pToRemove) => {
         if (!window.confirm(`Delete phrase "${pToRemove}"?`)) return;
         await savePhrases(currentPhrases.filter(p => p !== pToRemove));
       };


       if (brokenMode && activeDevice) {
          const childId = `${activeDevice.identity.name}${activeDevice.identity.pin}`;
          const childName = displayName(childId);
          const busy = brokenStatus.busy;
          const status = brokenStatus.msg ? (
            <p className={`text-sm mt-3 leading-relaxed ${brokenStatus.error ? 'text-danger' : brokenStatus.done ? 'text-ok font-bold' : 'text-muted'}`}>{brokenStatus.msg}</p>
          ) : null;
          const card = (key, title, body, tone, children) => (
            <div className={`w-full shrink-0 text-left bg-card border ${tone} rounded-card mb-3 overflow-hidden`}>
              <button disabled={busy} onClick={() => { setBrokenStep(k => k === key ? null : key); setBrokenStatus({ busy: false, msg: '', error: false }); }}
                className="w-full text-left p-4 active:bg-sunken disabled:opacity-60">
                <div className="flex items-center justify-between">
                  <div className="font-bold text-ink">{title}</div>
                  <ChevronRight className={`w-5 h-5 text-muted shrink-0 transition-transform ${brokenStep === key ? 'rotate-90' : ''}`} />
                </div>
                <p className="text-sm text-muted mt-1 leading-relaxed">{body}</p>
              </button>
              {brokenStep === key && <div className="px-4 pb-4 pt-4 border-t border-rule">{children}</div>}
            </div>
          );
          return (
             <div className="p-6 pb-10">
                <button disabled={busy} onClick={closeBroken} className="flex items-center text-muted font-bold mb-6 disabled:opacity-40"><ArrowLeft className="w-5 h-5 mr-1"/> Back</button>
                <h2 className="text-2xl font-bold mb-2">Device won't turn on?</h2>
                <p className="text-muted mb-6 leading-relaxed">If {childName}'s Dot Dash is broken, lost, or can't be switched on, you can still release it from your account.</p>

                {card('replace', 'Replace with a new Dot Dash',
                  `Keep ${childId}, with its friends, quick messages, points and settings, and move it to new hardware.`,
                  'border-rule',
                  <>
                    <ol className="list-decimal list-inside text-sm text-muted space-y-1 mb-3 leading-relaxed">
                      <li>Turn on the new Dot Dash and connect it to Wi-Fi.</li>
                      <li>On it, open <strong>TOOLS &gt; LINK CODE</strong> (PAIRING on older Dot Dashes).</li>
                      <li>Enter the code it shows.</li>
                    </ol>
                    <input type="text" placeholder="New device's code" maxLength={6} disabled={busy || brokenStatus.done}
                      className="w-full bg-sunken px-4 py-3 rounded-control outline-none font-device placeholder:normal-case text-center uppercase text-lg tracking-widest border border-rule focus:border-accent mb-3"
                      value={replaceCode} onChange={e => setReplaceCode(e.target.value.toUpperCase().replace(/[^0-9A-F]/g, ''))} />
                    <button onClick={brokenStatus.done ? closeBroken : handleReplace} disabled={busy}
                      className="w-full py-3 text-accent-ink font-bold bg-accent rounded-control active:opacity-90 disabled:opacity-50">
                      {brokenStatus.done ? 'Done' : busy ? 'Working…' : `Move ${childId} to the new device`}
                    </button>
                    <p className="text-[13px] text-muted mt-2 leading-relaxed">Wi-Fi stays with each device: the new one keeps the network it was set up on.</p>
                    {status}
                  </>)}

                {card('remove', 'Remove it without replacing',
                  `Release the broken device from your account. ${childId} becomes free to use again.`,
                  'border-danger',
                  <>
                    <p className="text-sm text-muted mb-3 leading-relaxed">This can't be undone. Type <strong>{childId}</strong> to confirm.</p>
                    <input type="text" placeholder={childId} disabled={busy}
                      className="w-full bg-sunken px-4 py-3 rounded-control outline-none font-device text-center uppercase text-lg tracking-wider border border-rule focus:border-accent mb-3"
                      value={brokenConfirm} onChange={e => setBrokenConfirm(e.target.value.toUpperCase())} />
                    <button onClick={handleRemoveBroken} disabled={busy}
                      className="w-full py-3 text-danger-ink font-bold bg-danger rounded-control active:opacity-90 disabled:opacity-50">
                      {busy ? 'Removing…' : `Remove ${childId}'s device`}
                    </button>
                    {status}
                  </>)}
             </div>
          );
       }

       if (unlinkMode) {
          return (
             <div className="p-6 h-full flex flex-col">
                <button onClick={()=>setUnlinkMode(false)} className="flex items-center text-muted font-bold mb-6"><ArrowLeft className="w-5 h-5 mr-1"/> Back</button>
                <h2 className="text-2xl font-bold mb-4">Unlink Device</h2>
                <p className="text-muted mb-6">Navigate to <SettingsIcon className="inline w-4 h-4 align-text-bottom" /> <strong>TOOLS &gt; LINK CODE</strong> (PAIRING on older Dot Dashes) on the Dot Dash and enter the code below to confirm unlinking.</p>
                <input type="text" placeholder="Link Code" className="w-full bg-card px-4 py-4 rounded-control outline-none font-device placeholder:normal-case text-center uppercase text-xl tracking-widest border border-rule focus:border-accent mb-6" value={unlinkCode} onChange={e=>setUnlinkCode(e.target.value)} />
                <button onClick={handleUnlink} className="w-full py-4 text-danger-ink font-bold bg-danger rounded-control active:opacity-90">Confirm Unlink</button>
                
                <button onClick={() => { setUnlinkMode(false); setBrokenMode(true); }}
                  className="mt-6 w-full bg-sunken border border-rule rounded-control p-4 text-left active:bg-rule flex items-start">
                  <div className="shrink-0 mt-0.5"><AlertTriangle className="w-5 h-5 text-muted" /></div>
                  <div className="ml-3 flex-1">
                    <h3 className="text-sm font-bold text-ink">Device won't turn on?</h3>
                    <p className="text-sm text-muted mt-1 leading-relaxed">Replace it or remove it without the code.</p>
                  </div>
                  <ChevronRight className="w-5 h-5 text-muted shrink-0 mt-0.5" />
                </button>
             </div>
          );
       }

       const displayFriends = friendsInOrder(activeDevice, parentProfile?.virtualId);

       return (
         <div className="p-6">
            <div className="flex justify-between items-center mb-6">
               <h1 className="font-device text-[26px]">Settings</h1>
               <button onClick={handleLogout} className="flex items-center px-4 py-2 bg-card text-ink font-bold rounded-full active:bg-sunken border border-rule">
                  <LogOut className="w-4 h-4 mr-2"/> Logout
               </button>
            </div>

            {/* This phone is also a contact on someone else's Dot Dash (Dot Dash
                Connect). The way over, since links and notifications are
                otherwise the only doors in once someone is signed in. */}
            {onContactMode && savedContactChats().some((c) => c.claim) && (
              <button onClick={onContactMode} className="w-full flex items-center justify-between p-4 mb-3 bg-card border border-rule rounded-card active:bg-sunken text-left">
                <div className="flex items-center space-x-3 min-w-0">
                  <div className="w-10 h-10 rounded-full bg-accent text-accent-ink flex items-center justify-center shrink-0"><MessageCircle className="w-5 h-5"/></div>
                  <div className="min-w-0">
                    <div className="font-bold text-ink text-base leading-tight">Dot Dash Connect</div>
                    <div className="text-[13px] text-muted">Your chats with other people's Dot Dashes</div>
                  </div>
                </div>
                <ChevronRight className="w-5 h-5 text-muted shrink-0 ml-2"/>
              </button>
            )}

            <div className="bg-card rounded-card p-5 border border-rule mb-4">
              <label className="text-[13px] text-muted font-bold uppercase">Your base call sign</label>
              <div className="text-xl font-device text-ink">{parentProfile.virtualId}</div>
            </div>

            <div className="bg-card rounded-card p-5 border border-rule mb-6">
              <div className="flex justify-between items-center mb-4 border-b border-rule pb-4">
                 <label className="text-[13px] text-muted font-bold uppercase">Active Dot Dash</label>
                 <select className="bg-sunken rounded-control px-3 py-1 font-bold outline-none border border-rule text-sm" value={activeChildId || ''} onChange={e => setActiveChildId(e.target.value)}>
                   {devices.map(d => <option key={d.id} value={d.id}>{d.identity.name}{d.identity.pin}</option>)}
                 </select>
              </div>

              {/* The child's points, as the device last reported them. Shown from
                  the device record when it has not reported this session, so the
                  figure is there whether or not the device is awake. */}
              {activeDevice && (devicePoints[activeDevice.id] ?? activeDevice.points) !== undefined && (
                <div className="flex items-center justify-between mb-4 -mt-1">
                  <div className="flex items-center text-ink">
                    <Star className="w-4 h-4 text-warn mr-2" />
                    <span className="font-bold">{devicePoints[activeDevice.id] ?? activeDevice.points}</span>
                    <span className="text-muted text-sm ml-1">points</span>
                  </div>
                  <span className="text-[13px] text-muted">
                    {devicePoints[activeDevice.id] !== undefined ? 'now' : 'last reported'}
                  </span>
                </div>
              )}

              {/* Find My Dot Dash. A small device gets lost; a sleeping one cannot
                  answer at once, so the wait is stated rather than hidden. */}
              {activeDevice && (
                <div className="mb-3">
                  {findRinging ? (
                    <button onClick={handleFindStop}
                      className="w-full flex items-center justify-center space-x-2 bg-danger text-danger-ink font-bold py-3 rounded-control active:opacity-90">
                      <Volume2 className="w-5 h-5"/><span>Stop ringing</span>
                    </button>
                  ) : (
                    <button onClick={handleFind} disabled={findWaiting}
                      className="w-full flex items-center justify-center space-x-2 bg-card border border-rule text-ink font-bold py-3 rounded-control active:bg-sunken disabled:text-muted">
                      <Volume2 className="w-5 h-5 text-accent"/>
                      <span>{findWaiting ? 'Waiting for your Dot Dash…' : 'Find my Dot Dash'}</span>
                    </button>
                  )}
                  <p className="text-[13px] text-muted mt-2 px-1 leading-snug">{findHint()}</p>
                  {findWaiting && !findRinging && (
                    <button onClick={handleFindStop} className="w-full text-[13px] text-muted mt-1 py-1 active:text-muted">Cancel</button>
                  )}
                </div>
              )}

              {/* Approved Friends (collapsible) */}
              <button onClick={() => setOpenFriends(o => !o)} className={`w-full flex items-center justify-between p-4 bg-sunken border border-rule active:bg-rule transition-colors ${openFriends ? 'rounded-t-card' : 'rounded-card mb-3'}`}>
                 <div className="flex items-center space-x-3 min-w-0">
                    <div className="w-10 h-10 rounded-full bg-accent text-accent-ink flex items-center justify-center shrink-0"><Users className="w-5 h-5"/></div>
                    <div className="text-left min-w-0">
                       <div className="font-bold text-ink text-base leading-tight">Friends</div>
                       <div className="text-[13px] text-muted">{displayFriends.length === 1 ? '1 friend' : `${displayFriends.length} friends`}</div>
                    </div>
                 </div>
                 <div className="flex items-center space-x-2 shrink-0 ml-2">
                    <svg viewBox="0 0 24 24" className={`w-5 h-5 text-muted transition-transform duration-200 ${openFriends ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
                 </div>
              </button>
              {openFriends && (
                <div className="border border-t-0 border-rule rounded-b-card bg-card p-4 mb-3">
                  <div className="flex space-x-2 mb-4">
                     <input type="text" placeholder="Call sign" className="flex-1 min-w-0 bg-sunken px-4 py-2 rounded-control outline-none uppercase font-device placeholder:normal-case border border-rule" value={newFriendId} onChange={e=>setNewFriendId(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} onKeyDown={e => { if (e.key === 'Enter') handleAddFriend(); }}/>
                     <button onClick={handleAddFriend} className="shrink-0 bg-accent text-accent-ink px-5 py-2 font-bold rounded-control active:opacity-90">Add</button>
                  </div>
                  {SHOW_PHONE_CONTACTS && (phoneForm ? (
                    <div className="bg-sunken border border-rule rounded-control p-3 mb-4 space-y-2">
                      <div className="font-bold text-ink text-sm flex items-center"><Phone className="w-4 h-4 text-accent mr-1.5"/>Add a phone number</div>
                      <input type="text" placeholder="Their name, like Grandma" maxLength="30" autoComplete="off" className="w-full bg-card px-3 py-2 rounded-control outline-none border border-rule" value={phoneForm.name} onChange={e => setPhoneForm(f => ({ ...f, name: e.target.value, error: '' }))}/>
                      <input type="tel" inputMode="tel" autoComplete="tel" placeholder="Mobile number" className="w-full bg-card px-3 py-2 rounded-control outline-none border border-rule" value={phoneForm.phone} onChange={e => setPhoneForm(f => ({ ...f, phone: e.target.value, error: '' }))} onKeyDown={e => { if (e.key === 'Enter' && phoneForm.name.trim() && phoneForm.phone.trim()) handleAddPhone(); }}/>
                      <p className="text-[13px] text-muted leading-snug">{deviceName} will be able to message this number, and they can message back. Next you'll ask them to send START to our number; nothing goes through until they do. Their number is stored encrypted and deleted if you remove them.</p>
                      {phoneForm.error && <p className="text-[13px] text-danger font-medium">{phoneForm.error}</p>}
                      <div className="flex space-x-2 pt-1">
                        <button onClick={() => setPhoneForm(null)} disabled={phoneForm.busy} className="flex-1 bg-card border border-rule text-muted py-2 font-bold rounded-control active:bg-sunken">Cancel</button>
                        <button onClick={handleAddPhone} disabled={phoneForm.busy || !phoneForm.name.trim() || !phoneForm.phone.trim()} className="flex-1 bg-accent text-accent-ink py-2 font-bold rounded-control active:opacity-90 disabled:bg-rule disabled:text-muted">{phoneForm.busy ? 'Adding…' : 'Add'}</button>
                      </div>
                    </div>
                  ) : (
                    <button onClick={() => { setSmsNote(''); setPhoneForm({ name: '', phone: '', busy: false, error: '' }); }} className="w-full flex items-center justify-center space-x-2 text-accent font-bold text-sm py-2 mb-4 rounded-control border border-dashed border-rule active:bg-sunken">
                      <Phone className="w-4 h-4"/><span>Add a phone number</span>
                    </button>
                  ))}
                  {SHOW_LINK_CONTACTS && (linkForm ? (
                    <div className="bg-sunken border border-rule rounded-control p-3 mb-4 space-y-2">
                      <div className="font-bold text-ink text-sm flex items-center"><LinkIcon className="w-4 h-4 text-accent mr-1.5"/>Add someone by link</div>
                      <input type="text" placeholder="Their name, like Grandma" maxLength="30" autoComplete="off" className="w-full bg-card px-3 py-2 rounded-control outline-none border border-rule" value={linkForm.name} onChange={e => setLinkForm(f => ({ ...f, name: e.target.value.toUpperCase(), error: '' }))} onKeyDown={e => { if (e.key === 'Enter' && linkForm.name.trim()) handleAddLink(); }}/>
                      <p className="text-[13px] text-muted leading-snug">You'll get a private link to send them. It opens a chat with {deviceName} in their browser, with no app or account needed, and works on one device only. You can remove them at any time.</p>
                      {linkForm.error && <p className="text-[13px] text-danger font-medium">{linkForm.error}</p>}
                      <div className="flex space-x-2 pt-1">
                        <button onClick={() => setLinkForm(null)} disabled={linkForm.busy} className="flex-1 bg-card border border-rule text-muted py-2 font-bold rounded-control active:bg-sunken">Cancel</button>
                        <button onClick={handleAddLink} disabled={linkForm.busy || !linkForm.name.trim()} className="flex-1 bg-accent text-accent-ink py-2 font-bold rounded-control active:opacity-90 disabled:bg-rule disabled:text-muted">{linkForm.busy ? 'Adding…' : 'Add'}</button>
                      </div>
                    </div>
                  ) : (
                    <button onClick={() => { setSmsNote(''); setPhoneForm(null); setLinkForm({ name: '', busy: false, error: '' }); }} className="w-full flex items-center justify-center space-x-2 text-accent font-bold text-sm py-2 mb-4 rounded-control border border-dashed border-rule active:bg-sunken">
                      <LinkIcon className="w-4 h-4"/><span>Add someone by link</span>
                    </button>
                  ))}
                  {SHOW_BRIDGE_CONTACTS && smsNote && (
                    <div className="text-sm text-ink bg-sunken border border-rule rounded-control px-3 py-2 mb-3">
                      <div className="flex items-start">
                        <span className="flex-1">{smsNote}</span>
                        <button onClick={() => { setSmsNote(''); setInviteFor(null); }} className="ml-2 text-accent font-bold" aria-label="Dismiss">×</button>
                      </div>
                      {inviteFor && (
                        <div className="flex space-x-2 mt-2">
                          <button onClick={() => handleShareInvite(inviteFor)} className="flex-1 bg-accent text-accent-ink py-2 font-bold rounded-control active:opacity-90">Send {inviteFor.contactName} {inviteFor.channel === 'web' ? 'their link' : 'the invite'}</button>
                          <button onClick={() => handleCopyInvite(inviteFor)} className="shrink-0 bg-card border border-rule text-accent px-4 py-2 font-bold rounded-control active:bg-sunken">{inviteCopied ? 'Copied' : 'Copy'}</button>
                        </div>
                      )}
                    </div>
                  )}
                  <ReorderList className="space-y-2" items={displayFriends} onReorder={saveFriends} renderItem={(f) => (
                    <>
                      {smsByFriend[f]?.channel === 'web' ? (() => { const c = smsByFriend[f]; return (
                        <span className="flex-1 min-w-0">
                          <span className="flex items-center font-bold text-ink min-w-0">
                            <LinkIcon className="w-4 h-4 text-accent mr-1.5 shrink-0"/>
                            <span className="truncate">{c.contactName}</span>
                          </span>
                          {c.status === 'pending' && (
                            <span className="block text-[13px] text-warn">Link not opened yet · <button onClick={() => handleNewLink(c)} className="underline font-medium">Send a new link</button></span>
                          )}
                          {c.status === 'active' && (
                            <span className="block text-[13px] text-ok">
                              Connected by link · {{ sms: 'SMS notifications', app: 'app notifications', browser: 'browser notifications' }[c.notifyBy] || 'no notifications'} · <button onClick={() => handleNewLink(c)} className="underline font-medium text-muted">New link</button>
                            </span>
                          )}
                          {c.status === 'stopped' && (
                            <span className="block text-[13px] text-muted">Left the chat · <button onClick={() => handleNewLink(c)} className="underline font-medium">Send a new link</button></span>
                          )}
                        </span>
                      ); })() : smsByFriend[f] ? (() => { const c = smsByFriend[f]; return (
                        <span className="flex-1 min-w-0">
                          <span className="flex items-center font-bold text-ink min-w-0">
                            <Phone className="w-4 h-4 text-accent mr-1.5 shrink-0"/>
                            <span className="truncate">{c.contactName}</span>
                            <span className="text-[13px] text-muted font-normal ml-2 shrink-0">{c.hint}</span>
                          </span>
                          {c.status === 'pending' && (
                            <span className="block text-[13px] text-warn">Waiting for them to send START to {formatPhone(c.poolNumber)} · <button onClick={() => handleShareInvite(c)} className="underline font-medium">Send invite</button></span>
                          )}
                          {c.status === 'active' && <span className="block text-[13px] text-ok">Connected · messages from {formatPhone(c.poolNumber)}</span>}
                          {c.status === 'stopped' && <span className="block text-[13px] text-muted">Messages turned off. They can send START to {formatPhone(c.poolNumber)}.</span>}
                        </span>
                      ); })() : (
                        <span className="flex-1 font-bold text-ink min-w-0 truncate">
                           {f} {f === parentProfile.virtualId && <span className="text-[13px] text-muted font-normal ml-2">(You)</span>}
                        </span>
                      )}
                      {f !== parentProfile.virtualId && (
                          <button onClick={() => handleRemoveFriend(f)} className="text-danger hover:text-danger p-1 ml-2 shrink-0 active:scale-95 transition-transform">
                            <Trash2 className="w-5 h-5"/>
                          </button>
                      )}
                    </>
                  )} />
                </div>
              )}

              {/* Custom Messages (collapsible) */}
              <button onClick={() => setOpenMessages(o => !o)} className={`w-full flex items-center justify-between p-4 bg-sunken border border-rule active:bg-rule transition-colors ${openMessages ? 'rounded-t-card' : 'rounded-card mb-3'}`}>
                 <div className="flex items-center space-x-3 min-w-0">
                    <div className="w-10 h-10 rounded-full bg-accent text-accent-ink flex items-center justify-center shrink-0"><MessageCircle className="w-5 h-5"/></div>
                    <div className="text-left min-w-0">
                       <div className="font-bold text-ink text-base leading-tight">Quick Messages</div>
                       <div className="text-[13px] text-muted">{currentPhrases.length === 1 ? '1 saved phrase' : `${currentPhrases.length} saved phrases`}</div>
                    </div>
                 </div>
                 <div className="flex items-center space-x-2 shrink-0 ml-2">
                    <svg viewBox="0 0 24 24" className={`w-5 h-5 text-muted transition-transform duration-200 ${openMessages ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
                 </div>
              </button>
              {openMessages && (
                <div className="border border-t-0 border-rule rounded-b-card bg-card p-4 mb-3">
                  <div className="flex space-x-2 mb-4">
                     <input type="text" placeholder="New message..." maxLength="20" className="flex-1 min-w-0 bg-sunken px-4 py-2 rounded-control outline-none uppercase font-device placeholder:normal-case border border-rule" value={newPhrase} onChange={e=>setNewPhrase(wireSafe(e.target.value).toUpperCase())} onKeyDown={e => { if (e.key === 'Enter') handleAddPhrase(); }}/>
                     <button onClick={handleAddPhrase} disabled={currentPhrases.length >= MAX_PHRASES} className="shrink-0 bg-accent text-accent-ink px-5 py-2 font-bold rounded-control active:opacity-90 disabled:bg-rule disabled:text-muted">Add</button>
                  </div>
                  <ReorderList className="space-y-2" items={currentPhrases} onReorder={savePhrases} renderItem={(p) => (
                    <>
                      <span className="flex-1 font-bold text-ink text-sm min-w-0 truncate">{p}</span>
                      <button onClick={() => handleRemovePhrase(p)} className="text-danger hover:text-danger p-1 ml-2 shrink-0 active:scale-95 transition-transform">
                        <Trash2 className="w-5 h-5"/>
                      </button>
                    </>
                  )} />
                </div>
              )}

              {/* Wi-Fi networks (collapsible) */}
              <button onClick={() => setOpenWifi(o => !o)} className={`w-full flex items-center justify-between p-4 bg-sunken border border-rule active:bg-rule transition-colors ${openWifi ? 'rounded-t-card' : 'rounded-card mb-3'}`}>
                 <div className="flex items-center space-x-3 min-w-0">
                    <div className="w-10 h-10 rounded-full bg-accent text-accent-ink flex items-center justify-center shrink-0"><Wifi className="w-5 h-5"/></div>
                    <div className="text-left min-w-0">
                       <div className="font-bold text-ink text-base leading-tight">Wi-Fi Networks</div>
                       <div className="text-[13px] text-muted">{wifiNets.length === 1 ? '1 network saved' : `${wifiNets.length} networks saved`}</div>
                    </div>
                 </div>
                 <div className="flex items-center space-x-2 shrink-0 ml-2">
                    <svg viewBox="0 0 24 24" className={`w-5 h-5 text-muted transition-transform duration-200 ${openWifi ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
                 </div>
              </button>
              {openWifi && (
                <div className="border border-t-0 border-rule rounded-b-card bg-card p-4 mb-3">
                  <div className="mb-4">
                    {/* The iOS app joins the device's own network and runs setup
                        in-app. A browser cannot: the page is served over HTTPS and
                        the portal is plain HTTP (mixed content, a hard block), the
                        portal sends no CORS headers, and -- the one that settles it
                        -- the device answers EVERY hostname with 192.168.4.1 while
                        you are joined to it (portalDns, Network.ino), so this very
                        page's own origin resolves to the device. A web app cannot
                        survive on a network built to make its domain point
                        elsewhere. So on the web the same button shows the manual
                        route instead of pretending to run it. */}
                    <button onClick={() => isNativeApp() ? setWifiSetupOpen(true) : setWifiHelpOpen(true)}
                      className="mb-2 text-sm font-bold text-accent-ink bg-accent rounded-full px-4 py-2 active:opacity-90">
                      WiFi Disconnected?
                    </button>
                    <p className="text-[13px] text-muted leading-relaxed">
                      Save up to 5 networks. The device picks whichever it finds.
                    </p>
                  </div>
                  <ul className="space-y-2 mb-4">
                    {wifiNets.map((n) => (
                       <li key={n.ssid} className="flex justify-between items-center bg-sunken p-3 rounded-control border border-rule">
                         <div className="min-w-0 flex-1">
                           <div className="font-bold text-ink text-sm truncate">{n.ssid}</div>
                           <div className="flex items-center gap-2 mt-0.5">
                             {/* Show/Hide only exists for a row saved before the
                                 app stopped keeping passwords. Every other row
                                 has nothing to reveal -- the password lives on
                                 the device and never comes back here. */}
                             {n.pass && n.pass !== WIFI_KEEP ? (
                               <>
                                 <span className="text-[13px] text-muted font-device truncate">
                                   {revealed[n.ssid] ? n.pass : '\u2022'.repeat(Math.min(n.pass.length, 12) || 4)}
                                 </span>
                                 <button onClick={() => setRevealed(r => ({ ...r, [n.ssid]: !r[n.ssid] }))}
                                   className="text-[13px] text-accent font-bold shrink-0">
                                   {revealed[n.ssid] ? 'Hide' : 'Show'}
                                 </button>
                               </>
                             ) : (
                               <span className="text-[13px] text-muted italic truncate">Password saved on the device</span>
                             )}
                           </div>
                         </div>
                         <button onClick={() => handleRemoveWifi(n.ssid)} className="text-danger hover:text-danger p-1 ml-2 shrink-0 active:scale-95 transition-transform">
                           <Trash2 className="w-5 h-5"/>
                         </button>
                       </li>
                    ))}
                    {wifiNets.length === 0 && (
                      <li className="text-sm text-muted text-center py-2">No networks saved yet.</li>
                    )}
                  </ul>
                  <div className="space-y-2">
                     <input type="text" placeholder="Network name (SSID)" className="w-full bg-sunken px-4 py-2 rounded-control outline-none font-bold border border-rule" value={newSsid} onChange={e=>setNewSsid(e.target.value)}/>
                     <div className="flex space-x-2">
                       <div className="flex-1 min-w-0 relative">
                         <input type={showNewPass ? 'text' : 'password'} placeholder="Password" autoComplete="new-password" autoCapitalize="none" autoCorrect="off"
                           className="w-full bg-sunken pl-4 pr-11 py-2 rounded-control outline-none border border-rule"
                           value={newWifiPass} onChange={e=>setNewWifiPass(e.target.value)}/>
                         <button type="button" onClick={() => setShowNewPass(v => !v)} aria-label={showNewPass ? 'Hide password' : 'Show password'}
                           className="absolute inset-y-0 right-0 px-3 flex items-center text-muted active:text-muted">
                           {showNewPass ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                         </button>
                       </div>
                       <button onClick={handleAddWifi} disabled={wifiNets.length >= 5 || !newSsid.trim()} className="shrink-0 bg-accent text-accent-ink px-5 py-2 font-bold rounded-control active:opacity-90 disabled:bg-rule disabled:text-muted">Add</button>
                     </div>
                  </div>
                  {wifiWhen && (
                    <div className="mt-3 bg-sunken border border-rule rounded-control p-4">
                      <div className="font-bold text-ink text-sm">Connect to “{wifiWhen.ssid}” now?</div>
                      <p className="text-[13px] text-muted mt-1 leading-relaxed">
                        It is saved either way. A saved network reaches the device the next time it is online — so if it is offline now, walk it onto this network instead.
                      </p>
                      <div className="flex gap-2 mt-3">
                        <button onClick={() => setWifiWhen(null)}
                          className="flex-1 py-2 text-sm font-bold rounded-control bg-card border border-rule text-ink active:bg-sunken">Save for later</button>
                        <button onClick={() => { setWifiPreset(wifiWhen); setWifiWhen(null); setWifiSetupOpen(true); }}
                          className="flex-1 py-2 text-sm font-bold rounded-control bg-accent text-accent-ink active:opacity-90">Connect now</button>
                      </div>
                    </div>
                  )}
                  {wifiNets.length >= 5 && <p className="text-[13px] text-muted mt-2">The device holds 5 networks. Remove one to add another.</p>}
                  {wifiSyncMsg && <p className="text-[13px] text-muted mt-2">{wifiSyncMsg}</p>}
                </div>
              )}


              {/* Arcade (collapsible) */}
              {activeDevice && (
                <>
                  <button onClick={() => setOpenArcade(o => !o)} className={`w-full flex items-center justify-between p-4 bg-sunken border border-rule active:bg-rule transition-colors ${openArcade ? 'rounded-t-card' : 'rounded-card mb-3'}`}>
                     <div className="flex items-center space-x-3 min-w-0">
                        <div className="w-10 h-10 rounded-full bg-accent text-accent-ink flex items-center justify-center shrink-0">
                          <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="5" r="2.6"/><line x1="12" y1="7.6" x2="12" y2="15"/><path d="M7 20 L9 15 L15 15 L17 20 Z"/></svg>
                        </div>
                        <div className="text-left min-w-0">
                           <div className="font-bold text-ink text-base leading-tight">Arcade</div>
                           <div className="text-[13px] text-muted">{arcadeWanted ? 'Games shown on this device' : 'Only Train shown'}</div>
                        </div>
                     </div>
                     <div className="flex items-center space-x-2 shrink-0 ml-2">
                        <span className={`text-[13px] font-bold h-[22px] px-2 flex items-center justify-center rounded-full ${arcadeWanted ? 'bg-ok text-ok-ink' : 'bg-sunken text-muted border border-rule'}`}>{arcadeWanted ? 'ON' : 'OFF'}</span>
                        <svg viewBox="0 0 24 24" className={`w-5 h-5 text-muted transition-transform duration-200 ${openArcade ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
                     </div>
                  </button>
                  {openArcade && (
                    <div className="border border-t-0 border-rule rounded-b-card bg-card p-4 mb-3">
                      <div className="flex items-center justify-between gap-4">
                        <p className="text-muted text-sm leading-relaxed flex-1">
                          Show the arcade games on {displayName(`${activeDevice.identity.name}${activeDevice.identity.pin}`)}'s device.
                          Turned off, only Train stays &mdash; the Morse practice.
                        </p>
                        <button
                          role="switch"
                          aria-checked={arcadeWanted}
                          aria-label="Arcade games"
                          onClick={handleToggleArcade}
                          className={`relative shrink-0 w-14 h-8 rounded-full transition-colors duration-200 ${arcadeWanted ? 'bg-ok' : 'bg-sunken border border-rule'}`}>
                          <span className={`absolute top-1 left-1 w-6 h-6 bg-card border border-muted rounded-full transition-transform duration-200 ${arcadeWanted ? 'translate-x-6' : 'translate-x-0'}`} />
                        </button>
                      </div>
                      <p className="mt-3 text-[13px] text-muted leading-snug">{arcadeStatus}</p>

                      {/* The limits the arcade normally keeps. Both off by default:
                          a Dot Dash out of the box still charges points and still
                          closes at 8pm. */}
                      {arcadeWanted && (
                        <div className="mt-4 pt-4 border-t border-rule space-y-4">
                          {[
                            { key: 'free', label: 'Play without points',
                              hint: 'Games open straight away instead of costing points. Points already earned are kept.' },
                            { key: 'late', label: 'Play after 8pm',
                              hint: 'Lifts the 8pm to 7am close. Without this the arcade sleeps overnight.' },
                          ].map(({ key, label, hint }) => (
                            <div key={key} className="flex items-center justify-between gap-4">
                              <div className="flex-1">
                                <div className="font-bold text-ink text-sm">{label}</div>
                                <p className="text-muted text-[13px] leading-relaxed mt-0.5">{hint}</p>
                              </div>
                              <button role="switch" aria-checked={rulesWanted[key]} aria-label={label}
                                onClick={() => handleToggleRule(key)}
                                className={`relative shrink-0 w-14 h-8 rounded-full transition-colors duration-200 ${rulesWanted[key] ? 'bg-ok' : 'bg-sunken border border-rule'}`}>
                                <span className={`absolute top-1 left-1 w-6 h-6 bg-card border border-muted rounded-full transition-transform duration-200 ${rulesWanted[key] ? 'translate-x-6' : 'translate-x-0'}`} />
                              </button>
                            </div>
                          ))}
                          {rulesReported !== undefined
                            && (rulesReported.free !== rulesWanted.free || rulesReported.late !== rulesWanted.late) && (
                            <p className="text-[13px] text-muted leading-snug">Sending to the Dot Dash…</p>
                          )}
                          {rulesReported === undefined && (rulesWanted.free || rulesWanted.late) && (
                            <p className="text-[13px] text-muted leading-snug">Applies the next time the Dot Dash connects. A Dot Dash on older firmware ignores these.</p>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              {/* Dot Dash Mode (collapsible): the morse typewriter for incoming
                  messages. Off, a morse message arrives whole, like a quick
                  message, instead of being tapped out letter by letter. */}
              {activeDevice && (
                <>
                  <button onClick={() => setOpenTypewriter(o => !o)} className={`w-full flex items-center justify-between p-4 bg-sunken border border-rule active:bg-rule transition-colors ${openTypewriter ? 'rounded-t-card' : 'rounded-card mb-3'}`}>
                     <div className="flex items-center space-x-3 min-w-0">
                        <div className="w-10 h-10 rounded-full bg-accent text-accent-ink flex items-center justify-center shrink-0">
                          <svg viewBox="0 0 24 24" className="w-5 h-5" fill="currentColor"><circle cx="5" cy="12" r="2.6"/><rect x="10" y="9.4" width="11" height="5.2" rx="2.6"/></svg>
                        </div>
                        <div className="text-left min-w-0">
                           <div className="font-bold text-ink text-base leading-tight">Dot Dash Mode</div>
                           <div className="text-[13px] text-muted">{typewriterWanted ? 'Morse typed out live' : 'Morse shown whole'}</div>
                        </div>
                     </div>
                     <div className="flex items-center space-x-2 shrink-0 ml-2">
                        <span className={`text-[13px] font-bold h-[22px] px-2 flex items-center justify-center rounded-full ${typewriterWanted ? 'bg-ok text-ok-ink' : 'bg-sunken text-muted border border-rule'}`}>{typewriterWanted ? 'ON' : 'OFF'}</span>
                        <svg viewBox="0 0 24 24" className={`w-5 h-5 text-muted transition-transform duration-200 ${openTypewriter ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
                     </div>
                  </button>
                  {openTypewriter && (
                    <div className="border border-t-0 border-rule rounded-b-card bg-card p-4 mb-3">
                      <div className="flex items-center justify-between gap-4">
                        <p className="text-muted text-sm leading-relaxed flex-1">
                          Turn off/on Morse typewriter for incoming messages on {displayName(`${activeDevice.identity.name}${activeDevice.identity.pin}`)}'s device.
                          Off, a Morse message shows up whole, like a quick message, instead of being typed out with beeps.
                        </p>
                        <button
                          role="switch"
                          aria-checked={typewriterWanted}
                          aria-label="Morse typewriter"
                          onClick={handleToggleTypewriter}
                          className={`relative shrink-0 w-14 h-8 rounded-full transition-colors duration-200 ${typewriterWanted ? 'bg-ok' : 'bg-sunken border border-rule'}`}>
                          <span className={`absolute top-1 left-1 w-6 h-6 bg-card border border-muted rounded-full transition-transform duration-200 ${typewriterWanted ? 'translate-x-6' : 'translate-x-0'}`} />
                        </button>
                      </div>
                      <p className="mt-3 text-[13px] text-muted leading-snug">{typewriterStatus}</p>
                    </div>
                  )}
                </>
              )}

              {/* Advanced settings (collapsible): per-device settings that only
                  testers or advanced users need. One row that opens onto its
                  sections -- no rows nested inside it. Add future advanced
                  per-device settings here as further sections. */}
              {activeDevice && (() => {
                const name = displayName(`${activeDevice.identity.name}${activeDevice.identity.pin}`);
                const k = activeDevice.mqttKey || null;
                const ms = (t) => (t && t.toMillis ? t.toMillis() : 0);
                // A conflict -- another device tried to enroll with this device's
                // identity -- needs a parent, so it shows on the collapsed row too.
                const conflict = !!k && ms(k.conflictAt) > ms(k.resetAt);
                const since = k?.enrolledAt?.toDate ? k.enrolledAt.toDate().toLocaleDateString() : null;
                const sectionTitle = "text-[13px] font-bold uppercase tracking-wider flex items-center mb-2";
                return (
                  <>
                    <button onClick={() => setOpenAdvanced(o => !o)} className={`w-full flex items-center justify-between p-4 border transition-colors ${conflict ? 'bg-sunken border-danger active:bg-rule' : 'bg-sunken border-rule active:bg-rule'} ${openAdvanced ? 'rounded-t-card' : 'rounded-card mb-3'}`}>
                       <div className="flex items-center space-x-3 min-w-0">
                          <div className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${conflict ? 'bg-danger text-danger-ink' : 'bg-accent text-accent-ink'}`}>
                            <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>
                          </div>
                          <div className="text-left min-w-0">
                             <div className="font-bold text-ink text-base leading-tight">Advanced settings</div>
                             <div className={`text-[13px] ${conflict ? 'text-danger font-bold' : 'text-muted'}`}>
                               {conflict ? 'Connection security needs your attention' : (SHOW_BETA_FIRMWARE ? 'Unlink, connection security, beta firmware' : 'Unlink, connection security')}
                             </div>
                          </div>
                       </div>
                       <div className="flex items-center space-x-2 shrink-0 ml-2">
                          {conflict && <span className="bg-danger text-danger-ink text-[13px] font-bold min-w-[22px] h-[22px] px-1.5 flex items-center justify-center rounded-full">!</span>}
                          <svg viewBox="0 0 24 24" className={`w-5 h-5 transition-transform duration-200 ${conflict ? 'text-danger' : 'text-muted'} ${openAdvanced ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
                       </div>
                    </button>
                    {openAdvanced && (
                      <div className={`border border-t-0 rounded-b-card bg-card p-4 mb-3 divide-y divide-rule ${conflict ? 'border-danger' : 'border-rule'}`}>

                        {/* ---- Unlink ---- */}
                        <div className="pb-4">
                          <button onClick={() => setUnlinkMode(true)} className="w-full py-3 text-danger font-bold bg-card border border-danger rounded-control active:bg-sunken">Unlink Device</button>
                          <button onClick={() => setBrokenMode(true)} className="w-full mt-2 py-1 text-sm text-muted font-semibold active:text-muted">Device won't turn on? Replace or remove it</button>
                        </div>

                        {/* ---- Connection security ---- */}
                        <div className="py-4">
                          <h4 className={`${sectionTitle} ${conflict ? 'text-danger' : 'text-ink'}`}>
                            <svg viewBox="0 0 24 24" className="w-4 h-4 mr-2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                            Connection security
                          </h4>
                          {conflict ? (
                            <p className="text-danger text-sm leading-relaxed">
                              Another device tried to use {name}'s private connection. If you recently reset or replaced this Dot Dash, that was probably it. If not, reset the connection so only {name}'s device can use it.
                            </p>
                          ) : !k ? (
                            <p className="text-muted text-sm leading-relaxed">{name}'s Dot Dash uses the standard connection. It has not set up a private connection of its own yet.</p>
                          ) : k.disabled ? (
                            <p className="text-muted text-sm leading-relaxed">{name}'s Dot Dash is using the standard connection. Private connection is turned off for this device.</p>
                          ) : since ? (
                            <p className="text-muted text-sm leading-relaxed">{name}'s Dot Dash has its own private connection, set up {since}.</p>
                          ) : (
                            <p className="text-muted text-sm leading-relaxed">{name}'s Dot Dash is setting up its own private connection.</p>
                          )}
                          {k && (
                            <div className="mt-3 flex items-center justify-between gap-3">
                              <p className="text-[13px] text-muted leading-snug flex-1">{keyReset.msg}</p>
                              <button onClick={handleResetKey} disabled={keyReset.busy}
                                className={`shrink-0 text-sm font-bold rounded-full px-4 py-2 border disabled:opacity-50 ${conflict ? 'bg-danger text-danger-ink border-danger' : 'bg-card text-ink border-rule'}`}>
                                {keyReset.busy ? 'Resetting…' : 'Reset connection'}
                              </button>
                            </div>
                          )}
                        </div>

                        {/* ---- Beta firmware (beta only -- SHOW_BETA_FIRMWARE). Asks the
                            device to install its own latest test build; the device
                            picks the URL and waits for ENTER, so this sends no URL
                            and cannot install anything by itself. ---- */}
                        {SHOW_BETA_FIRMWARE && (
                          <div className="pt-4">
                            <h4 className={`${sectionTitle} text-ink`}>
                              <svg viewBox="0 0 24 24" className="w-4 h-4 mr-2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 3h6"/><path d="M10 3v6.5L4.6 18.2A2 2 0 0 0 6.3 21h11.4a2 2 0 0 0 1.7-2.8L14 9.5V3"/><path d="M7.5 15h9"/></svg>
                              Beta firmware
                              <span className="ml-2 text-warn-ink text-[11px] font-bold px-1.5 py-0.5 rounded-full bg-warn">BETA</span>
                            </h4>
                            <p className="text-muted text-sm leading-relaxed">
                              Install the newest test firmware on {name}'s device, ahead of the general release. Someone presses ENTER on the device to start; keep it plugged in until it restarts.
                            </p>
                            {firmware ? (
                              <p className="mt-2 text-[13px] text-muted font-device">v{firmware.version} &middot; {String(firmware.line || '').toUpperCase()} &middot; {firmware.build}</p>
                            ) : (
                              <p className="mt-2 text-[13px] text-muted leading-snug">This device hasn't reported its firmware. Devices need one update through their setup page before they can be updated from here.</p>
                            )}
                            <div className="mt-3 flex items-center justify-between gap-3">
                              <p className="text-[13px] text-muted leading-snug flex-1">{betaUpdate?.deviceId === activeDevice.id ? betaUpdate.msg : ''}</p>
                              <button onClick={handleBetaUpdate} disabled={!firmware}
                                className="shrink-0 text-sm font-bold rounded-full px-4 py-2 border bg-warn text-warn-ink border-warn disabled:opacity-40">
                                Install beta
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                );
              })()}

            </div>

            {wifiHelpOpen && (
              <div className="fixed inset-0 z-50 bg-ground overflow-y-auto flex flex-col">
                <div className="p-4 shrink-0" style={{ paddingTop: 'calc(env(safe-area-inset-top) + 1rem)' }}>
                  <button onClick={() => setWifiHelpOpen(false)} className="p-2 text-muted hover:text-ink font-bold flex items-center transition-colors">
                    <ArrowLeft className="w-5 h-5 mr-1"/> Back
                  </button>
                </div>
                <div className="flex-1 px-4 pb-8 max-w-lg w-full mx-auto">
                  <h2 className="font-device text-ink text-[22px] leading-tight mb-2">Reconnect a Dot Dash</h2>
                  <p className="text-sm text-muted leading-relaxed mb-5">
                    Your Dot Dash makes its own Wi-Fi network when it cannot find a saved one.
                    Join it from this phone or computer and tell it which network to use.
                  </p>
                  <div className="mb-6"><WifiSetupSlides paired doneLabel="Done" onDone={() => setWifiHelpOpen(false)} /></div>
                  <div className="rounded-control border border-rule bg-sunken p-4">
                    <p className="text-[13px] text-muted leading-relaxed">
                      While you are joined to <strong className="text-ink">Dot Dash Setup</strong> you have no
                      internet, so this page will not reload until you rejoin your usual network.
                    </p>
                  </div>
                  <p className="text-[13px] text-muted leading-relaxed mt-4">
                    The Dot Dash app for iPhone does these steps for you.
                  </p>
                </div>
              </div>
            )}

            {wifiSetupOpen && activeDevice && (
              <div className="fixed inset-0 z-50 bg-ground overflow-y-auto flex flex-col">
                <div className="p-4 shrink-0" style={{ paddingTop: 'calc(env(safe-area-inset-top) + 1rem)' }}>
                  <button onClick={() => setWifiSetupOpen(false)} className="p-2 text-muted hover:text-ink font-bold flex items-center transition-colors">
                    <ArrowLeft className="w-5 h-5 mr-1"/> Back
                  </button>
                </div>
                <div className="flex-1 flex flex-col items-center justify-center p-6">
                  {/* The pairing code is the last six characters of the device's
                      MAC, which is also this document's id -- so it can be checked
                      even on devices paired before the code was stored. */}
                  <DeviceWifiSetup
                    mode="reconnect"
                    presetSsid={wifiPreset?.ssid}
                    presetPass={wifiPreset?.pass}
                    expectedCode={String(activeDevice.id).replace(/:/g, '').slice(-6).toUpperCase()}
                    childName={displayName(`${activeDevice.identity.name}${activeDevice.identity.pin}`)}
                    mqttClient={mqttClient}
                    isDeviceOnline={() => !!childOnlineStatus?.[activeDevice.id]}
                    onDone={() => { setWifiSetupOpen(false); setWifiPreset(null); }} />
                </div>
              </div>
            )}

            <button onClick={startAddDeviceFlow} className="w-full py-3 bg-card text-accent font-bold rounded-control mb-6 flex items-center justify-center border border-rule active:bg-sunken"><Plus className="w-5 h-5 mr-1"/> Add another device</button>

            {/* In the web app this sits directly above Add to Home Screen on
                purpose: on iPhone the one is a precondition for the other, and a
                parent who taps this from a Safari tab needs the next box to be
                the answer. The native app shows no such box -- see below. */}
            <div className="bg-card rounded-card p-5 border border-rule mb-4">
              <h3 className="font-bold text-ink mb-3 text-sm uppercase tracking-wider flex items-center">
                  <Bell className="w-4 h-4 mr-2" /> Notifications
              </h3>
              <div className="flex items-center justify-between gap-4">
                <p className="text-muted text-sm leading-relaxed flex-1">
                    Get alerted when a Dot Dash messages you, someone new messages
                    them, a timer needs approving, or a battery runs low.
                </p>
                <button
                  role="switch"
                  aria-checked={pushOn}
                  aria-label="Notifications"
                  onClick={handleTogglePush}
                  disabled={pushState.busy}
                  className={`relative shrink-0 w-14 h-8 rounded-full transition-colors duration-200 disabled:opacity-50 ${pushOn ? 'bg-ok' : 'bg-sunken border border-rule'}`}>
                  <span className={`absolute top-1 left-1 w-6 h-6 bg-card border border-muted rounded-full transition-transform duration-200 ${pushOn ? 'translate-x-6' : 'translate-x-0'}`} />
                </button>
              </div>
              {pushState.busy && <p className="mt-3 text-sm text-muted">Working...</p>}
              {pushState.msg && (
                <p className="mt-3 text-sm text-muted leading-snug">{pushState.msg}</p>
              )}
            </div>

            {/* Web only. In the native app there is nothing to add -- it IS the
                app on the Home Screen -- and a card about Safari and "the web app"
                is the kind of reference to another platform App Review flags.
                Also hidden once the web app is already running from the Home
                Screen, where it would be telling someone to do what they did. */}
            {!isNativeApp() && !isStandalone() && (
              <div className="bg-card rounded-card p-5 border border-rule mb-6">
                <h3 className="font-bold text-ink mb-3 text-sm uppercase tracking-wider flex items-center">
                    <Share className="w-4 h-4 mr-2" /> Add to Home Screen (iOS)
                </h3>
                <ol className="list-decimal list-inside text-muted space-y-2 text-sm leading-relaxed">
                    <li>Open the web app url in the Safari browser</li>
                    <li>Tap the Share button at the bottom of the screen</li>
                    <li>Scroll down and select "Add to Home Screen"</li>
                </ol>
              </div>
            )}

            {/* Account deletion. Required by App Store guideline 5.1.1(v), and
                kept plainly visible rather than buried -- a deletion a reviewer
                has to hunt for is treated as not offered. */}
            <div className="mt-6 mb-2">
              <button onClick={handleDeleteAccount} disabled={!!deleting}
                className="w-full py-4 text-danger-ink font-bold bg-danger rounded-control active:opacity-90 disabled:bg-rule disabled:text-muted">
                {deleting || 'Delete My Account'}
              </button>
              <p className="text-[13px] text-muted mt-2 text-center leading-relaxed">
                Unpairs every Dot Dash, erases your messages and removes your base call sign.
                This cannot be undone.
              </p>
            </div>
         </div>
       );
    }

    // ==============================================
    //                MAIN APP VIEWS
    // ==============================================
    function ChatView({ unreadByChild = {}, mqttClient, messages, setMessages, parentProfile, devices, activeChildId, setActiveChildId, childOnlineStatus, activeChildLabel, user, deviceVoice = {} }) {
      const [inputText, setInputText] = useState('');
      const messagesEndRef = useRef(null);

      const activeDevice = devices.find(d => d.id === activeChildId);

      const activeMessages = messages.filter(m => !isGameTraffic(m.type) && (
        (m.isMe && m.target === activeChildLabel) || (!m.isMe && m.sender === activeChildLabel))
      ).sort((a, b) => a.id - b.id);

      useEffect(() => { messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [activeMessages]);

      // ---- Walkie call (shown only for an ONLINE device with walkie hardware) ----
      const [call, setCall] = useState(walkieCall.getState());
      useEffect(() => walkieCall.subscribe(setCall), []);
      const canCall = !!(activeDevice && childOnlineStatus[activeDevice.id] && deviceVoice[activeDevice.id]);
      const callingThis = call.deviceHash && call.deviceHash === activeDevice?.hashedId;
      // Leaving the chat or switching device ends the call.
      useEffect(() => () => walkieCall.hangup(), [activeDevice?.hashedId]);
      // The panel disappearing (device went offline, marker lost) must not strand a call.
      useEffect(() => { if (!canCall) walkieCall.hangup(); }, [canCall]);
      const startCall = () => {
        if (!mqttClient || !parentProfile?.virtualId || !activeDevice) return;
        walkieCall.start({ mqttClient, user, deviceHash: activeDevice.hashedId, label: activeChildLabel, parentId: parentProfile.virtualId });
      };
      const callName = displayName(activeChildLabel);
      const noSelect = { WebkitUserSelect: 'none', userSelect: 'none', WebkitTouchCallout: 'none', touchAction: 'none' };

      // ---- Voice note / Walkie toggle ----
      const hasVoice = !!(activeDevice && deviceVoice[activeDevice.id]);
      const [panel, setPanel] = useState('none');          // 'none' | 'voice' | 'walkie'
      const [rec, setRec] = useState('idle');               // idle | starting | recording | recorded | sending
      const [recMs, setRecMs] = useState(0);
      const [recMsg, setRecMsg] = useState('');
      const [recDone, setRecDone] = useState(null);        // { url, duration, bytes }
      const [previewing, setPreviewing] = useState(false);
      const hold = useRef({ ctl: null, timer: null, gen: 0 });
      const doneRef = useRef(null);
      const callActive = !!callingThis && ['starting', 'calling', 'active'].includes(call.phase);
      const recBusy = rec === 'starting' || rec === 'recording' || rec === 'sending';
      const toggleLocked = callActive || recBusy;

      const stopPreview = () => {
        if (vnoteCurrent && vnoteCurrent.preview) vnoteCurrent.stop();
        setPreviewing(false);
      };
      // Throw away whatever is being recorded or waiting to send; release the mic.
      const discardRec = (keepMsg = false) => {
        const h = hold.current;
        h.gen++;
        clearInterval(h.timer); h.timer = null;
        if (h.ctl) { h.ctl.abort(); h.ctl = null; }
        if (vnoteCurrent && vnoteCurrent.preview) vnoteCurrent.stop();
        if (doneRef.current) { URL.revokeObjectURL(doneRef.current.url); doneRef.current = null; }
        setRecDone(null); setPreviewing(false); setRecMs(0); setRec('idle');
        if (!keepMsg) setRecMsg('');
      };
      // Switching device or leaving the chat.
      useEffect(() => () => { discardRec(); setPanel('none'); }, [activeDevice?.hashedId]);
      // The row disappearing (marker lost) closes everything.
      useEffect(() => { if (!hasVoice) { discardRec(); setPanel('none'); } }, [hasVoice]);
      // Walkie closes when the device goes offline and no call is in progress.
      useEffect(() => { if (!canCall && panel === 'walkie' && !callActive) setPanel('none'); }, [canCall, callActive, panel]);

      const togglePanel = (which) => {
        if (toggleLocked) return;
        if (which === 'walkie' && !canCall) return;
        if (panel === which) { if (which === 'voice') discardRec(); setPanel('none'); }
        else { if (panel === 'voice') discardRec(); setPanel(which); }
      };

      const finishHold = async () => {
        const h = hold.current;
        const ctl = h.ctl;
        if (!ctl) return;
        const gen = h.gen;
        h.ctl = null; clearInterval(h.timer); h.timer = null;
        const pcm = await ctl.stop();
        if (gen !== h.gen) return;
        if (pcm.length / WIRE_RATE < VNOTE_MIN_S) { setRec('idle'); setRecMs(0); setRecMsg('Hold the button while you talk.'); return; }
        // Wire copy: quiet on purpose (the walkie plays it with ~x12 drive). Preview copy: loud.
        const wire = vnoteScale(pcm, 0.12, 8);
        const preview = vnoteScale(pcm, 0.9, 16);
        const done = { url: URL.createObjectURL(vnoteWav(preview)), duration: pcm.length / WIRE_RATE, bytes: floatToInt16LE(wire) };
        doneRef.current = done;
        setRecDone(done); setRec('recorded'); setRecMs(0);
      };
      const beginHold = (e) => {
        e.preventDefault();
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) {}
        if (rec !== 'idle' || callActive) return;
        stopPreview();
        setRecMsg('');
        const ctl = vnoteRecord();
        if (!ctl) { setRecMsg("This browser can't record."); return; }
        const h = hold.current;
        const gen = ++h.gen;
        h.ctl = ctl;
        setRec('starting'); setRecMs(0);
        ctl.ready.then(() => {
          if (gen !== h.gen || h.ctl !== ctl) return;
          const t0 = Date.now();
          setRec('recording');
          h.timer = setInterval(() => {
            const ms = Date.now() - t0;
            setRecMs(Math.min(ms, VNOTE_MAX_S * 1000));
            if (ms >= VNOTE_MAX_S * 1000) finishHold();
          }, 100);
        }, (err) => {
          if (gen !== h.gen) return;
          h.gen++; h.ctl = null;
          setRec('idle'); setRecMs(0);
          setRecMsg((err && err.friendly) || "Couldn't start recording.");
        });
      };
      const playPreview = () => {
        if (!recDone) return;
        if (previewing) { stopPreview(); return; }
        if (vnoteCurrent) vnoteCurrent.stop();
        if (!vnoteEl) { vnoteEl = new Audio(); vnoteEl.setAttribute('playsinline', ''); vnoteEl.preload = 'auto'; }
        try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
        const el = vnoteEl;
        const handle = { preview: true, stop: () => { el.onended = null; try { el.pause(); } catch (e) {} if (vnoteCurrent === handle) vnoteCurrent = null; setPreviewing(false); } };
        vnoteCurrent = handle;
        el.src = recDone.url; el.currentTime = 0;
        el.onended = () => handle.stop();
        setPreviewing(true);
        el.play().catch(() => handle.stop());
      };
      const sendVoiceNote = async () => {
        if (!recDone || rec !== 'recorded' || !activeDevice || !mqttClient || !parentProfile?.virtualId || !user) return;
        stopPreview();
        const done = recDone, h = hold.current, gen = h.gen;
        const deviceHash = activeDevice.hashedId;
        const target = activeChildLabel;
        setRec('sending'); setRecMsg('');
        const post = (token) => fetch(`${VNOTE_BASE}/vnote/app-send?to=${encodeURIComponent(deviceHash)}`, {
          method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' }, body: done.bytes,
        });
        let status = 0, id = '';
        try {
          let token = await vnoteToken(user, deviceHash, false, true);
          let res = await post(token);
          if (res.status === 401) { token = await vnoteToken(user, deviceHash, true, true); res = await post(token); }
          status = res.status;
          if (res.ok) id = (await res.text()).trim();
        } catch (e) { status = (e && e.status) || 0; }
        if (!id) {
          if (gen !== h.gen) return;
          setRec('recorded');
          setRecMsg(status === 429 ? 'Too many voice notes just now. Try again in a minute.'
            : status === 403 ? "Voice notes aren't available for this device."
            : "Couldn't send the voice note. Try again.");
          return;
        }
        // Already sent server-side; tell the walkie and show the bubble even if the panel moved on.
        const sentAt = Date.now();
        try { mqttClient.publish(`doorbell/msg/${deviceHash}/${sentAt}`, `VNOTE,${id},${parentProfile.virtualId}`, { qos: 1, retain: true }); } catch (e) {}
        vnoteBuffers.set(id, { url: done.url, duration: done.duration });
        if (doneRef.current === done) doneRef.current = null;   // the cache owns the url now
        setMessages(prev => [...prev, {
          id: sentAt, ts: sentAt, type: 'VNOTE', text: id, sender: parentProfile.virtualId, target, isMe: true,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        }]);
        if (gen === h.gen) { discardRec(); setPanel('none'); }
      };

      const handleSend = async (type = 'MORSE') => {
        if (!mqttClient || !parentProfile?.virtualId || !activeDevice) return;
        let payload = wireSafe(inputText).trim();
        if (!payload) return;
        
        const baseTopic = `doorbell/msg/${activeDevice.hashedId}`;
        const queueTopic = `${baseTopic}/${Date.now()}`;
        const messageString = `${type},${payload},${parentProfile.virtualId}`;

        // Publish ONLY to the per-message queue topic. Its unique id lets the
        // device's persistent replay guard dedupe reliably. (Previously we also
        // published to the id-less base topic, which the device receives via its
        // overlapping `.../#` subscription -- that second copy is only guarded by
        // a 3s window and slips through when message handling blocks, arriving twice.)
        mqttClient.publish(queueTopic, messageString, { qos: 1, retain: true });
        
        const sentAt = Date.now();
        setMessages(prev => [...prev, {
          id: sentAt, ts: sentAt, type: type, text: payload, sender: parentProfile.virtualId, target: activeChildLabel, isMe: true,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        }]);
        setInputText('');
      };

      return (
        <div className="flex flex-col h-full relative">
          {/* The contact row. A call sign is a string the device itself shows,
              so it is set in the device face -- the one place the pixel type
              earns its keep on this screen.
              Online is TWO channels, not one: a filled dot or a hollow ring,
              and the state in the button's accessible name. It was a 10px
              green-or-grey dot, which is colour alone carrying the only
              indication of whether a message can even arrive (WCAG 1.4.1),
              and 2.5px of it at that. */}
          <div className="shrink-0 flex space-x-2 overflow-x-auto pb-3 pt-2 hide-scrollbar mb-2 border-b border-rule">
            {devices.map(device => {
               const childLabel = `${device.identity.name}${device.identity.pin}`;
               const online = childOnlineStatus[device.id] || false;
               const isActive = activeChildId === device.id;
               const unread = unreadByChild[childLabel] || 0;
               return (
                 <button 
                   key={device.id} onClick={() => setActiveChildId(device.id)}
                   aria-current={isActive ? 'true' : undefined}
                   aria-label={`${displayName(childLabel)}, ${online ? 'online' : 'offline'}${!isActive && unread > 0 ? `, ${unread} unread` : ''}`}
                   className={`min-h-[44px] px-4 py-2.5 rounded-full font-device flex flex-shrink-0 items-center space-x-2 transition-colors duration-200 ${isActive ? 'bg-accent text-accent-ink' : 'bg-card text-ink border border-rule'}`}
                 >
                   <span aria-hidden="true" className={`w-2.5 h-2.5 rounded-full shrink-0 ${online
                     ? (isActive ? 'bg-accent-ink' : 'bg-ok')
                     : `border-2 ${isActive ? 'border-accent-ink' : 'border-rule'}`}`} />
                   <span>{displayName(childLabel)}</span>
                   {/* Unread count for this child. Hidden on the chat you are
                       currently looking at, because opening it is what marks it
                       read -- leaving a number on the open conversation would
                       be telling you about messages you can see. */}
                   {!isActive && unread > 0 && (
                     <span aria-hidden="true" className="bg-alert text-alert-ink text-[13px] font-bold min-w-[20px] h-[20px] px-1.5 flex items-center justify-center rounded-full">
                       {unread > 99 ? '99+' : unread}
                     </span>
                   )}
                 </button>
               )
            })}
          </div>

          {/* The stream. 8px between messages, --r-bubble with a 6px tail on
              the corner that points at its sender, and the two bubble ROLES
              rather than the accent: outgoing is --sent (white on #2563eb,
              5.17:1 -- it was white on #3b82f6 at 3.68:1, the worst contrast
              in the app and on the words a parent is actually reading);
              incoming is --recv, which is the card colour and 17.39:1, so what
              the Dot Dash said gets the best numbers on the screen.
              The incoming hairline is not decoration: --recv IS --card, so
              without it the bubble has no edge at all. */}
          <div className="flex-1 overflow-y-auto space-y-2 pb-4 pt-1">
            {activeMessages.length === 0 && (
              <div className="flex flex-col items-center text-center mt-10 px-4">
                <Mark grid={24} px={48} className="text-rule mb-3" />
                <p className="font-bold text-ink">No messages yet with {displayName(activeChildLabel)}</p>
                <p className="text-muted text-[15px] mt-1">Say hello — what you send appears on its screen.</p>
              </div>
            )}
            {(() => { const dv = dayDividers(activeMessages); return activeMessages.map((msg, i) => (
              <React.Fragment key={msg.id}>
              {dv[i] && <DateDivider label={dv[i]} />}
              <div className={`flex flex-col ${msg.isMe ? 'items-end' : 'items-start'}`}>
                <div className={`max-w-[82%] px-3.5 py-2.5 break-words whitespace-pre-wrap rounded-bubble ${msg.isMe
                  ? 'bg-sent text-sent-ink rounded-br-[6px]'
                  : 'bg-recv text-recv-ink border border-rule rounded-bl-[6px]'}`}>
                  {msg.type === 'PULSE' && <Volume2 className="inline mr-2 w-5 h-5" />}
                  {(msg.type === 'MORSE' || msg.type === 'TEXT') && <span>{msg.text}</span>}
                  {msg.type === 'VNOTE' && (activeDevice && user ? <VoiceNotePlayer noteId={msg.text} device={activeDevice} user={user} /> : <span><Volume2 className="inline mr-2 w-5 h-5" />Voice note</span>)}
                </div>
                <span className="text-[13px] text-muted mt-1 px-1">{msg.timestamp}</span>
              </div>
              </React.Fragment>
            )); })()}
            <div ref={messagesEndRef} />
          </div>

          <div className="shrink-0 bg-ground pt-2 pb-2">
            {/* "Text Message..." was the placeholder. The copy rule is
                message, never text -- and this field is not SMS anyway. */}
            <div className="flex items-center space-x-2 bg-card rounded-full px-4 py-2 border border-rule">
              <input type="text" placeholder="Message…" aria-label={`Message ${displayName(activeChildLabel)}`} value={inputText} onChange={(e) => setInputText(wireSafe(e.target.value))} onKeyDown={(e) => e.key === 'Enter' && handleSend('MORSE')} className="flex-1 min-w-0 outline-none bg-transparent py-1 text-lg text-ink placeholder:text-muted" />
              <button onClick={() => handleSend('MORSE')} disabled={!inputText} aria-label="Send" className="bg-accent text-accent-ink p-2 rounded-full disabled:bg-rule disabled:text-muted flex-shrink-0 transition-colors">
                <Send className="w-5 h-5 ml-0.5" />
              </button>
            </div>
            {hasVoice && (
              <div role="group" aria-label="Voice note or walkie" className="mt-3 flex space-x-2">
                {/* Two real buttons, not a segmented strip: the strip sat in the
                    sunken colour and read as part of the background. */}
                <button type="button" onClick={() => togglePanel('voice')} disabled={toggleLocked} aria-pressed={panel === 'voice'}
                  className={`flex-1 flex items-center justify-center py-3 rounded-control border-2 font-bold transition-colors active:opacity-90 disabled:opacity-50 ${panel === 'voice' ? 'bg-accent border-accent text-accent-ink' : 'bg-card border-ink text-ink'}`}>
                  <Mic className={`w-5 h-5 mr-2 shrink-0 ${panel === 'voice' ? '' : 'text-accent'}`} />
                  Voice note
                </button>
                <button type="button" onClick={() => togglePanel('walkie')} disabled={toggleLocked || !canCall} aria-pressed={panel === 'walkie'}
                  aria-label={canCall ? 'Walkie' : `Walkie needs ${callName} to be online`}
                  title={canCall ? undefined : `Walkie needs ${callName} to be online`}
                  className={`flex-1 flex items-center justify-center py-3 rounded-control border-2 font-bold transition-colors active:opacity-90 disabled:opacity-40 ${panel === 'walkie' ? 'bg-accent border-accent text-accent-ink' : 'bg-card border-ink text-ink'}`}>
                  <WalkieIcon className={`w-5 h-5 mr-2 shrink-0 ${panel === 'walkie' ? '' : 'text-accent'}`} />
                  Walkie
                </button>
              </div>
            )}
            {panel === 'walkie' && canCall && (
              <div className="mt-3 flex flex-col items-center space-y-2" style={noSelect}>
                {(!callingThis || call.phase === 'idle') && (
                  <button onClick={startCall} className="w-full bg-accent text-accent-ink font-bold py-3 rounded-control active:opacity-90">
                    Call {callName}
                  </button>
                )}
                {callingThis && call.phase === 'starting' && <p className="text-muted text-sm">Starting call...</p>}
                {callingThis && call.phase === 'calling' && (
                  <>
                    <p className="text-muted font-semibold">Calling {callName}...</p>
                    <button onClick={() => walkieCall.hangup()} className="w-full bg-sunken border border-rule text-ink font-bold py-3 rounded-control">Cancel</button>
                  </>
                )}
                {callingThis && call.phase === 'busy' && <p className="text-muted font-semibold">Busy</p>}
                {callingThis && call.phase === 'active' && (
                  <>
                    <p className="text-muted font-semibold">In call with {callName}</p>
                    <button
                      onPointerDown={(e) => { e.preventDefault(); try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) {} walkieCall.pttDown(); }}
                      onPointerUp={() => walkieCall.pttUp()}
                      onPointerCancel={() => walkieCall.pttUp()}
                      onLostPointerCapture={() => walkieCall.pttUp()}
                      onContextMenu={(e) => e.preventDefault()}
                      className={`w-40 h-40 rounded-full font-bold text-lg select-none ${call.talking ? 'bg-danger text-danger-ink' : 'bg-accent text-accent-ink'}`}
                      style={noSelect}
                    >
                      {call.talking ? 'Talking...' : call.rxTalking ? `${callName} is talking` : 'Hold to talk'}
                    </button>
                    <button onClick={() => walkieCall.hangup()} className="w-full bg-danger text-danger-ink font-bold py-3 rounded-control">Hang up</button>
                  </>
                )}
                {call.notice && <p className="text-sm text-muted text-center">{call.notice}</p>}
              </div>
            )}
            {panel === 'voice' && hasVoice && (
              <div className="mt-3 flex flex-col items-center space-y-2" style={noSelect}>
                {(rec === 'idle' || rec === 'starting' || rec === 'recording') && (
                  <>
                    <button
                      onPointerDown={beginHold}
                      onPointerUp={finishHold}
                      onPointerCancel={finishHold}
                      onLostPointerCapture={finishHold}
                      onContextMenu={(e) => e.preventDefault()}
                      disabled={callActive}
                      className={`w-40 h-40 rounded-full font-bold text-lg select-none disabled:opacity-40 ${rec === 'recording' ? 'bg-danger text-danger-ink' : 'bg-accent text-accent-ink'}`}
                      style={noSelect}
                    >
                      {rec === 'recording' ? 'Recording...' : 'Hold to record'}
                    </button>
                    {rec === 'recording' && (
                      <div className="w-full flex flex-col items-center space-y-1" role="timer" aria-label={`${Math.ceil((VNOTE_MAX_S * 1000 - recMs) / 1000)} seconds left`}>
                        <p className="text-muted font-semibold">{Math.ceil((VNOTE_MAX_S * 1000 - recMs) / 1000)}s left</p>
                        <div className="w-full h-2 rounded-full bg-sunken border border-rule overflow-hidden">
                          <div className="h-full bg-danger" style={{ width: `${100 - (recMs / (VNOTE_MAX_S * 1000)) * 100}%` }} />
                        </div>
                      </div>
                    )}
                  </>
                )}
                {(rec === 'recorded' || rec === 'sending') && recDone && (
                  <>
                    <p className="text-muted font-semibold">Voice note, {fmtDuration(recDone.duration)}</p>
                    <div className="w-full flex space-x-2">
                      <button onClick={playPreview} disabled={rec === 'sending'} className="flex-1 bg-sunken border border-rule text-ink font-bold py-3 rounded-control disabled:opacity-50">{previewing ? 'Stop' : 'Play'}</button>
                      <button onClick={sendVoiceNote} disabled={rec === 'sending'} className="flex-1 bg-accent text-accent-ink font-bold py-3 rounded-control disabled:opacity-60">{rec === 'sending' ? 'Sending…' : 'Send'}</button>
                    </div>
                    <div className="w-full flex space-x-2">
                      <button onClick={() => discardRec()} disabled={rec === 'sending'} className="flex-1 bg-sunken border border-rule text-ink font-bold py-3 rounded-control disabled:opacity-50">Redo</button>
                      <button onClick={() => { discardRec(); setPanel('none'); }} disabled={rec === 'sending'} className="flex-1 bg-sunken border border-rule text-ink font-bold py-3 rounded-control disabled:opacity-50">Cancel</button>
                    </div>
                  </>
                )}
                {recMsg && <p className="text-sm text-muted text-center" role="status">{recMsg}</p>}
              </div>
            )}
          </div>
        </div>
      );
    }

    function MonitorView({ monitorMessages, devices, activeChildId, setActiveChildId, activeChildLabel, pendingApprovals = [], setPendingApprovals, mqttClient, lowBattery = {}, setLowBattery, pendingFriendReqs = [], setPendingFriendReqs, user, parentProfile, deviceContacts = {}, deviceFirmware = {} }) {
      const activeMonitorMsgs = monitorMessages.filter(m => m.childMac === activeChildId && !isGameTraffic(m.type)).sort((a, b) => b.id - a.id);

      // Entries from the database carry the recipient's HASH -- that is what
      // travels on the wire, so a recipient stays pseudonymous there. Turned back
      // into the friend's id here, against this family's own friend lists.
      const [friendByHash, setFriendByHash] = useState({});
      useEffect(() => {
        let alive = true;
        (async () => {
          const ids = new Set();
          if (parentProfile?.virtualId) ids.add(parentProfile.virtualId);
          for (const d of devices) {
            (d.friends || []).forEach((f) => ids.add(f));
            if (d.identity) ids.add(`${d.identity.name}${d.identity.pin}`);
          }
          const pairs = await Promise.all([...ids].map(async (id) => [await hashId(id), id]));
          if (alive) setFriendByHash(Object.fromEntries(pairs));
        })();
        return () => { alive = false; };
      }, [devices, parentProfile]);
      const whoIs = (v) => (/^[0-9a-f]{64}$/.test(v || '') ? (friendByHash[v] || 'A Friend') : v);

      // Shown for EVERY linked device, not just the selected one: a flat battery
      // on the child you are not currently looking at is exactly the one you
      // would otherwise miss.
      const lowBatteryDevices = devices.filter(d => lowBattery[d.id]);

      // Dismissing empties the device's retained slot rather than hiding the
      // card locally. The device publishes only when it GOES low, so nothing
      // refills the slot until it has a new low battery to report -- and the
      // warning leaves every phone on this account, not just this one.
      const dismissLowBattery = async (d) => {
        setLowBattery(prev => {
          const next = { ...prev };
          delete next[d.id];
          return next;
        });
        const hash = d.hashedId || await hashId(d.identity.name + d.identity.pin);
        try { mqttClient?.publish(`doorbell/monitor/${hash}/battery`, '', { qos: 1, retain: true }); } catch (e) {}
      };

      // Only show requests still worth answering. A stranger added through
      // Settings instead of this card leaves the retained topic behind, so drop
      // those here AND clear the slot -- otherwise the card outlives the
      // question it was asking.
      const liveFriendReqs = pendingFriendReqs.filter(req => {
        const dev = devices.find(d => d.id === req.childMac);
        if (dev && (dev.friends || []).includes(req.strangerId)) {
          try { if (mqttClient) mqttClient.publish(req.topic, "", { retain: true }); } catch (e) {}
          return false;
        }
        return true;
      });

      const respondFriendReq = async (req, accept) => {
        // A request whose "call sign" is not shaped like one came from a device
        // that mis-split a payload, not from a real stranger. Clear it, never
        // write it: a comma or pipe in a contact list corrupts the next sync.
        if (accept && !isCallSign(req.strangerId)) {
          alert("That contact request looks garbled, so it wasn't added. If someone is trying to reach this Dot Dash, add their call sign by hand in Friends.");
          accept = false;
        }
        if (accept) {
          const dev = devices.find(d => d.id === req.childMac);
          if (dev) {
            // Same shape as adding a friend by hand in Settings: the parent's own
            // id is always kept in the list, the new friend goes on top, then the
            // write and the device push.
            const current = friendsInOrder(dev, parentProfile?.virtualId);
            if (!current.includes(req.strangerId)) {
              const limit = contactLimitFor(dev, deviceContacts, deviceFirmware);
              if (limit == null && current.length >= CONTACTS_FLOOR) {
                // Left unanswered on purpose, so it can be approved once the device has reported.
                alert(CONTACTS_CHECKING);
                return;
              }
              if (limit != null && current.length >= limit) {
                // Left unanswered on purpose, so it can be approved after a removal.
                alert(`${displayName(`${dev.identity.name}${dev.identity.pin}`)} already has ${limit} friends, the most that Dot Dash holds. Remove one in Settings, then approve this request.`);
                return;
              }
              const updatedFriends = [req.strangerId, ...current];
              try {
                await updateDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'devices', dev.id), { friends: updatedFriends });
                if (mqttClient) mqttClient.publish(`doorbell/cmd/${dev.hashedId}`, `CMD,SYNC_FRIENDS,${updatedFriends.join('|')}`, { qos: 1, retain: true });
              } catch (e) {}
            }
          }
        }
        // Clear the retained request either way -- declining is an answer too,
        // and an unanswered slot would re-surface on the next app load.
        try { if (mqttClient) mqttClient.publish(req.topic, "", { retain: true }); } catch (e) {}
        // A declined in-person pairing: tell the device to forget the nearby peer.
        // req.childHash is already the hashed topic key (from the topic itself).
        if (!accept && req.nearby) {
          try { if (mqttClient) mqttClient.publish(`doorbell/cmd/${req.childHash}`, `CMD,NBFORGET,${req.strangerId}`, { qos: 1, retain: true }); } catch (e) {}
        }
        setPendingFriendReqs(prev => prev.filter(r => !(r.childMac === req.childMac && r.strangerId === req.strangerId)));
      };

      const respondApproval = (appr, grant) => {
        if (mqttClient && typeof mqttClient.publish === 'function') {
          const cmd = grant ? `CMD,GRANT_TIMER,${appr.points},${appr.reqId}` : `CMD,DENY_TIMER,${appr.reqId}`;
          mqttClient.publish(`doorbell/cmd/${appr.childHash}`, cmd, { qos: 1, retain: true });
          mqttClient.publish(appr.topic, "", { retain: true }); // clear the retained request
        }
        setPendingApprovals(prev => prev.filter(p => p.reqId !== appr.reqId));
      };

      return (
        <div className="flex flex-col h-full overflow-hidden">
          <h1 className="text-3xl font-bold mb-4 shrink-0 px-2">Log</h1>

          {lowBatteryDevices.length > 0 && (
            <div className="shrink-0 space-y-3 mb-4">
              {lowBatteryDevices.map(d => (
                <div key={d.id} className="bg-card rounded-card p-4 border border-rule border-l-[3px] border-l-danger relative">
                  <button onClick={() => dismissLowBattery(d)}
                    aria-label={`Dismiss low battery warning for ${displayName(`${d.identity.name}${d.identity.pin}`)}`}
                    className="absolute top-0 right-0 w-11 h-11 flex items-center justify-center text-muted active:text-ink">
                    <X className="w-4 h-4" />
                  </button>
                  <div className="flex items-center space-x-2 mb-2 pr-8 text-danger font-bold text-sm">
                    <BatteryLow className="w-5 h-5" />
                    <span>Low battery</span>
                  </div>
                  <p className="text-ink leading-snug">
                    <span className="font-device">{displayName(`${d.identity.name}${d.identity.pin}`)}</span>{' '}
                    needs charging. The battery icon is blinking on the device.
                  </p>
                  <p className="text-muted text-[13px] mt-2">Clears on its own once it's plugged in.</p>
                </div>
              ))}
            </div>
          )}

          {liveFriendReqs.length > 0 && (
            <div className="shrink-0 space-y-3 mb-4">
              {liveFriendReqs.map(req => (
                <div key={req.childMac + req.strangerId} className="bg-card rounded-card p-4 border border-rule border-l-[3px] border-l-accent">
                  <div className="flex items-center space-x-2 mb-2 text-accent font-bold text-sm">
                    <UserPlus className="w-5 h-5" />
                    <span>{req.nearby ? 'Met in person' : 'New contact request'}</span>
                  </div>
                  <p className="text-ink mb-3 leading-snug">
                    {req.nearby ? (<>
                      <span className="text-[13px] text-muted">Paired in person</span><br/>
                      <span className="font-device">{displayName(req.childLabel)}</span> paired with{' '}
                      <span className="font-device">{displayName(req.strangerId)}</span> in person.
                    </>) : (<>
                      <span className="font-device">{displayName(req.strangerId)}</span> sent a message to{' '}
                      <span className="font-device">{displayName(req.childLabel)}</span>, but isn't on their
                      friends list.
                    </>)}
                    <br/>Add them to Friends?
                    <br/><span className="text-[13px] text-muted">Full ID: <span className="font-device">{req.strangerId}</span></span>
                  </p>
                  <div className="flex space-x-3">
                    <button onClick={() => respondFriendReq(req, true)}
                      className="flex-1 flex items-center justify-center space-x-2 bg-accent text-accent-ink active:opacity-90 font-bold py-3 rounded-control">
                      <CheckCircle2 className="w-5 h-5" />
                      <span>Add to Friends</span>
                    </button>
                    <button onClick={() => respondFriendReq(req, false)}
                      className="flex-1 flex items-center justify-center space-x-2 bg-card active:bg-sunken text-ink font-bold py-3 rounded-control border border-rule">
                      <X className="w-5 h-5" />
                      <span>Ignore</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {pendingApprovals.length > 0 && (
            <div className="shrink-0 space-y-3 mb-4">
              {pendingApprovals.map(appr => (
                <div key={appr.reqId} className="bg-card rounded-card p-4 border border-rule border-l-[3px] border-l-warn">
                  <div className="flex items-center space-x-2 mb-2 text-warn font-bold text-sm">
                    <Clock className="w-5 h-5" />
                    <span>Timer completed</span>
                  </div>
                  <p className="text-ink mb-3 leading-snug">
                    <span className="font-device">{displayName(appr.childLabel)}</span> finished a{' '}
                    <span className="font-bold">{appr.minutes}-minute</span> focus timer.
                    <br/>Grant <span className="font-bold">{appr.points} point{appr.points > 1 ? 's' : ''}</span>?
                  </p>
                  <div className="flex space-x-3">
                    <button onClick={() => respondApproval(appr, true)}
                      className="flex-1 flex items-center justify-center space-x-2 bg-accent text-accent-ink active:opacity-90 font-bold py-3 rounded-control">
                      <CheckCircle2 className="w-5 h-5" />
                      <span>Approve +{appr.points}</span>
                    </button>
                    <button onClick={() => respondApproval(appr, false)}
                      className="flex-1 flex items-center justify-center space-x-2 bg-card active:bg-sunken text-ink font-bold py-3 rounded-control border border-rule">
                      <X className="w-5 h-5" />
                      <span>Deny</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* The same contact row as Chat, to the pixel: one accent, one
              shape, the call sign in the device face. It used to be indigo
              here and blue there, which read as two different products. */}
          <div className="shrink-0 flex space-x-2 overflow-x-auto pb-3 hide-scrollbar mb-2 border-b border-rule">
            {devices.map(device => {
               const childLabel = `${device.identity.name}${device.identity.pin}`;
               const isActive = activeChildId === device.id;
               return (
                 <button 
                   key={device.id} onClick={() => setActiveChildId(device.id)}
                   aria-current={isActive ? 'true' : undefined}
                   aria-label={`${displayName(childLabel)}${lowBattery[device.id] ? ', low battery' : ''}`}
                   className={`min-h-[44px] px-4 py-2.5 rounded-full font-device flex flex-shrink-0 items-center space-x-2 transition-colors duration-200 ${isActive ? 'bg-accent text-accent-ink' : 'bg-card text-ink border border-rule'}`}
                 >
                   <span>{displayName(childLabel)}</span>
                   {lowBattery[device.id] && <BatteryLow aria-hidden="true" className={`w-4 h-4 ${isActive ? 'text-accent-ink' : 'text-danger'}`} />}
                 </button>
               )
            })}
          </div>

          <div className="flex-1 overflow-y-auto space-y-3 pb-4 pt-2">
            {activeMonitorMsgs.length === 0 && (
               <div className="flex flex-col items-center text-center mt-10 px-4">
                 <Mark grid={24} px={48} className="text-rule mb-3" />
                 <p className="font-bold text-ink">Nothing logged yet</p>
                 <p className="text-muted text-[15px] mt-1">Messages sent and received appear here.</p>
               </div>
            )}

            {/* One card per entry. Direction is carried by the ORDER of the two
                call signs and by the arrow between them, not by a green or
                indigo wash behind the words: the two tints were the only thing
                telling the two apart, and a parent who cannot distinguish them
                had no second channel. The child is always the one in ink, the
                other party is muted, both in the device face because both are
                strings the Dot Dash itself displayed. */}
            {(() => { const dv = dayDividers(activeMonitorMsgs); return activeMonitorMsgs.map((msg, i) => {
              const isOutgoing = msg.direction === 'out';
              const monitorDevice = devices.find(d => d.id === activeChildId);
              const other = displayName(whoIs(msg.otherParty));
              const child = displayName(activeChildLabel);
              return (
                <React.Fragment key={msg.id}>
                {dv[i] && <DateDivider label={dv[i]} />}
                <div className="bg-card rounded-card p-4 border border-rule">
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center space-x-2 text-sm font-device min-w-0"
                         aria-label={isOutgoing ? `${child} sent to ${other}` : `${other} sent to ${child}`}>
                       <span className={`truncate ${isOutgoing ? 'text-ink' : 'text-muted'}`}>{isOutgoing ? child : other}</span>
                       <ArrowRight aria-hidden="true" className="w-4 h-4 shrink-0 text-muted" />
                       <span className={`truncate ${isOutgoing ? 'text-muted' : 'text-ink'}`}>{isOutgoing ? other : child}</span>
                    </div>
                    <span className="text-[13px] text-muted shrink-0 ml-2">{msg.timestamp}</span>
                  </div>

                  <div className="p-3 rounded-control text-ink bg-sunken break-words">
                    {msg.type === 'PULSE' && <div className="flex items-center text-muted"><Volume2 className="w-4 h-4 mr-2 shrink-0" /> Buzz / Notification</div>}
                    {(msg.type === 'MORSE' || msg.type === 'TEXT') && <span>{msg.text}</span>}
                    {/* A walkie voice note (walkie repo VoiceNote.ino). msg.text is the
                        note's id on the server; VoiceNotePlayer fetches and plays it. */}
                    {msg.type === 'VNOTE' && (monitorDevice && user ? <VoiceNotePlayer noteId={msg.text} device={monitorDevice} user={user} /> : <div className="flex items-center text-muted"><Volume2 className="w-4 h-4 mr-2 shrink-0" /> Voice note</div>)}
                  </div>
                </div>
                </React.Fragment>
              );
            }); })()}
          </div>
        </div>
      );
    }

    // Device-screen mock: black 4:1 panel (128x32 OLED), white device font. Stays
    // black in both themes on purpose -- it is a picture of the hardware.
    function OledMock({ children, label }) {
      return (
        <div role="img" aria-label={label} className="bg-black text-white font-device w-full max-w-[220px] aspect-[4/1] flex items-center overflow-hidden">
          {children}
        </div>
      );
    }
    const OledTools = () => (
      <OledMock label="Dot Dash screen showing TOOLS">
        <div className="flex items-center gap-3 px-4">
          <SettingsIcon className="w-6 h-6 text-white" />
          <span className="text-xl leading-none">TOOLS</span>
        </div>
      </OledMock>
    );
    const OledSetup = () => (
      <OledMock label="Dot Dash screen showing WI-FI SETUP, Join WiFi Network: Dot Dash Setup, Hold ENTER to Exit">
        <div className="px-3 text-[9px] leading-[1.15] whitespace-nowrap">
          <div>WI-FI SETUP</div>
          <div>Join WiFi Network:</div>
          <div>&gt; Dot Dash Setup &lt;</div>
          <div>Hold ENTER to Exit</div>
        </div>
      </OledMock>
    );

    // 128x32 OLED drawn as an SVG in the panel's own pixel coordinates, so a
    // glyph can be placed exactly where the firmware puts it. Text is laid out
    // with textLength so each character takes its real 6px (size 1) or 12px
    // (size 2) cell regardless of the font that renders it.
    function OledPixels({ label, children }) {
      return (
        <svg role="img" aria-label={label} viewBox="0 0 128 32" className="bg-black text-white font-device w-full block" fill="currentColor">
          {children}
        </svg>
      );
    }
    const oledText = (x, baseY, size, str, fill) => (
      <text x={x} y={baseY} fill={fill} fontSize={size === 2 ? 14 : 8} textLength={str.length * 6 * size} lengthAdjust="spacingAndGlyphs" style={{ fontFamily: 'inherit' }}>{str}</text>
    );
    // STATE_SETTINGS_MAIN with WIFI selected: "TOOLS:" header (size 1, 0,0),
    // option in size 2 at (0,16). The bracket styling in that block is only the
    // BACK row, so WIFI is plain text.
    const OledToolsWifi = () => (
      <OledPixels label="Dot Dash screen inside TOOLS, showing the WIFI option">
        {oledText(1, 7, 1, "TOOLS:")}
        {oledText(1, 30, 2, "WIFI")}
      </OledPixels>
    );
    // Home screen as drawn by drawConnIcon() when online: fillCircle(115,10,1)
    // plus drawCircleHelper(115,10,4 and 8, top-right quadrant), pixel for
    // pixel. Points badge top left, "DOT DASH" size 2 at (16,16).
    const OledOnline = ({ clock, pts = 0 }) => (
      <OledPixels label={clock ? `Dot Dash clock screen showing 3:45 PM${pts ? ` and ${pts} points` : ''}, with the Wi-Fi symbol in the upper right corner` : "Dot Dash home screen with the Wi-Fi symbol in the upper right corner"}>
        <path d="M116 6h1v1h-1zM119 9h1v1h-1zM117 7h1v1h-1zM118 8h1v1h-1zM118 7h1v1h-1zM116 2h1v1h-1zM123 9h1v1h-1zM117 2h1v1h-1zM123 8h1v1h-1zM118 3h1v1h-1zM122 7h1v1h-1zM119 3h1v1h-1zM122 6h1v1h-1zM120 4h1v1h-1zM121 5h1v1h-1zM115 9h1v1h-1zM115 10h1v1h-1zM115 11h1v1h-1zM114 10h1v1h-1zM116 10h1v1h-1z" />
        {/* drawPointsBadge(): drawRect(0,0,len*6+3,11), the count at (2,2). */}
        <rect x="0.5" y="0.5" width={String(pts).length * 6 + 2} height="10" fill="none" stroke="currentColor" strokeWidth="1" />
        {oledText(2, 9, 1, String(pts))}
        {/* Clock screen: getShortTime() ("%I:%M %p", leading zero stripped) in
            size 2 at (16,16), the same spot the home label uses. */}
        {oledText(16, 30, 2, clock ? "3:45 PM" : "DOT DASH")}
      </OledPixels>
    );
    // Miniature of the device's Wi-Fi portal page (WebUI.h): a card with a
    // heading, three labelled fields and a button, inside a hint of a phone pop-up.
    // A picture only -- no inputs, nothing focusable.
    function PortalMock() {
      const field = (label, value, kind) => (
        <div>
          <div className="text-[8px] font-bold uppercase text-muted leading-none mb-0.5">{label}</div>
          <div className="flex items-center justify-between border border-rule rounded-control bg-ground px-2 h-5 text-[10px] leading-none text-ink">
            <span className={kind === 'pass' ? 'tracking-widest' : ''}>{value}</span>
            {kind === 'select' && <svg viewBox="0 0 10 6" className="w-2 h-1.5 text-muted" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><polyline points="1 1 5 5 9 1"/></svg>}
          </div>
        </div>
      );
      return (
        <div role="img" aria-label="Miniature of the Wi-Fi Setup page: Wi-Fi network Home Wi-Fi, a password, timezone US Eastern Time, and a Connect and Restart button" className="w-full max-w-[220px] mx-auto bg-sunken border border-rule rounded-card overflow-hidden">
          <div className="flex items-center justify-center h-4 border-b border-rule text-[8px] leading-none text-muted" aria-hidden="true">192.168.4.1</div>
          <div className="p-2" aria-hidden="true">
            <div className="bg-card border border-rule rounded-control p-2 space-y-1.5">
              <div className="text-center text-[11px] font-bold text-ink leading-none">Wi-Fi Setup</div>
              {field("Wi-Fi Network", "Home Wi-Fi", "select")}
              {field("Password", "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022", "pass")}
              {field("Timezone", "US Eastern Time", "select")}
              <div className="bg-accent text-accent-ink text-[10px] font-bold text-center rounded-control py-1 leading-none">Connect &amp; Restart</div>
            </div>
          </div>
        </div>
      );
    }
    const WifiGlyph = ({ className = "w-5 h-5" }) => (
      <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/>
      </svg>
    );
    // A generic phone Wi-Fi list, not a copy of any OS screen. Dot Dash Setup is
    // open, so no lock on it.
    function PhoneWifiList() {
      const rows = [{ n: "Home Wi-Fi", lock: true }, { n: "Dot Dash Setup", hi: true }, { n: "Neighbor 5G", lock: true }];
      return (
        <div role="img" aria-label="A phone's list of Wi-Fi networks with Dot Dash Setup highlighted" className="bg-card border border-rule rounded-card overflow-hidden w-full max-w-[220px]">
          {rows.map((r, i) => (
            <div key={r.n} className={`flex items-center gap-2 px-3 py-1.5 text-sm ${i > 0 ? 'border-t border-rule' : ''} ${r.hi ? 'bg-accent text-accent-ink font-bold' : 'text-ink'}`}>
              <WifiGlyph className="w-4 h-4 shrink-0" />
              <span className="flex-1">{r.n}</span>
              {r.lock && <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 text-muted shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>}
            </div>
          ))}
        </div>
      );
    }
    const DownArrow = () => <svg viewBox="0 0 24 24" className="w-4 h-4 text-muted" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="6 13 12 19 18 13"/></svg>;

    // Pieces shared by the web slides and the iOS flow, so the two cannot drift.
    const OpenSetupMocks = () => (
      <div className="flex flex-col items-center gap-1"><div className="w-full max-w-[176px]"><OledTools /></div><DownArrow /><div className="w-full max-w-[176px]"><OledToolsWifi /></div><DownArrow /><div className="w-full max-w-[176px]"><OledSetup /></div></div>
    );
    function SlideCard({ s }) {
      return (
        <div className="space-y-3">
          <div className="text-xs font-bold uppercase tracking-widest text-accent">{s.eyebrow}</div>
          <h2 className="text-xl font-bold text-ink">{s.head}</h2>
          <p className="text-base text-ink leading-relaxed">{s.body}</p>
          {s.pic}
          {s.see && <p className="text-base text-ink leading-relaxed"><span className="font-bold">You'll see: </span>{s.see}</p>}
          {s.tip && <p className="bg-sunken rounded-control p-3 text-sm text-muted leading-relaxed">{s.tip}</p>}
        </div>
      );
    }

    // ---------------------------------------------------------------------
    // Firmware bitmaps, for the slide pictures. Each is the 24x24 array from
    // dot_dash_7_3/Icons.h (Adafruit GFX drawBitmap: 3 bytes a row, MSB first),
    // pasted as hex, so a mock of a menu screen draws the REAL icon rather than
    // a lookalike. fwBits() turns one into a single SVG path of 1px runs.
    // ---------------------------------------------------------------------
    const FW_ICON_HEX = {
      envelope: "0000000000000000000000003ffffc30000c38001c2c00342600642300c421818420c304206604203c042018042000042000042000042000043ffffc000000000000000000000000",
      friends: "0000000000000f81f01fc3f81fc3f81fc3f80f81f00000000000000f81f01fc3f83fe7fc3fe7fc3fe7fc3fe7fc3fe7fc3fe7fc3fe7fc3fe7fc3fe7fc000000000000000000000000",
      train: "0000000000000003f87ff3f87ff1f03fe1f03061f03061f03061f03ffffc3ffffc3ffffc3ffffc3ffffc3ffffc3ffffc07c3e00fe7f00ee7700fe7f007c3e00381c0000000000000",
      arcade: "000000000000003c00007e0000ff0000ff0000ff0000ff0000ff00007e0000180000180000180000180000180000180001ff8003ffc003ffc007ffe007ffe0000000000000000000",
      timer: "0000000000001ffff81ffff808001004ff20027e40013c800099000042000024000018000018000024000042000081000100800200400400200800101ffff81ffff8000000000000",
      tools: "00000000e70003e7c007e7e003ffc011ff883bffdc3ffffc7ffffe7fc3fe7f81fe0f81f00f81f07f81fe7fc3fe7ffffe3ffffc3bffdc11ff8803ffc007e7e003e7c000e700000000",
      quick: "0000000000000000001ffff83ffffc6000066000066000066000066318c66318c66000066000066000066000063ffffc1ffff80f80000f00000e00000c0000000000000000000000",
      dotdash: "0000000000000000000000000000000000000000000000001c00003e1ffe7f1ffe7f1ffe7f1ffe3e1ffe1c0000000000000000000000000000000000000000000000000000000000",
      emoji: "000000007e0003ffc00781e00e00701c003838001c30000c30000c61818661818660000660000660000660000630810c307e0c38001c1c00380e00700781e003ffc0007e00000000",
      back: "00000000000000000000780000f80001fe0003ffc001ffe000f8f000783802003803001807001c07001c07001c03001803803803803801e0f000ffe0007fc0000e00000000000000",
    };
    const fwBitsCache = {};
    function fwBits(name) {
      if (fwBitsCache[name]) return fwBitsCache[name];
      const hex = FW_ICON_HEX[name];
      const bit = (x, y) => (parseInt(hex.substr((y * 3 + (x >> 3)) * 2, 2), 16) >> (7 - (x & 7))) & 1;
      let d = '';
      for (let y = 0; y < 24; y++) {
        let x = 0;
        while (x < 24) {
          if (!bit(x, y)) { x++; continue; }
          let e = x; while (e < 24 && bit(e, y)) e++;
          d += `M${x} ${y}h${e - x}v1h-${e - x}z`;
          x = e;
        }
      }
      return (fwBitsCache[name] = d);
    }
    // display.drawBitmap(x, y, icon, 24, 24, WHITE) inside an OledPixels.
    const OledIcon = ({ name, x, y }) => <path d={fwBits(name)} transform={`translate(${x} ${y})`} shapeRendering="crispEdges" />;
    // display.setCursor(x, y); display.print(str) -- y is the cursor's top, as in
    // the firmware, and the baseline is worked out from the text size.
    const fwText = (x, y, size, str, fill) => oledText(x, y + (size === 2 ? 14 : 7), size, str, fill);

    // The screens the slides show, each from the firmware that draws it.
    // INBOX / FRIENDS / TRAIN / ARCADE / TIMER / TOOLS: drawMainMenuRow(), icon at
    // (4,4), label in size 2 at (34,8).
    const OledMenu = ({ icon, label }) => (
      <OledPixels label={`Dot Dash main menu showing ${label}`}>
        <OledIcon name={icon} x={4} y={4} />
        {fwText(34, 8, 2, label)}
      </OledPixels>
    );
    // STATE_CONTACTS: "FRIENDS:" header, the name in size 2 at (14,16), and the
    // online dot (a fillCircle at (4,23), r 2) when that friend is online.
    const OledFriend = ({ name, online = false }) => (
      <OledPixels label={`Dot Dash FRIENDS list showing ${name}${online ? ', with the online dot' : ''}`}>
        {fwText(0, 0, 1, "FRIENDS:")}
        {fwText(14, 16, 2, name)}
        {online && <circle cx="4.5" cy="23.5" r="2.5" />}
      </OledPixels>
    );
    // STATE_CHOOSE_WHAT: the send strip. Three icons at rest, 40px apart with the
    // focused one centred at x=52, and its name in size 1 underneath at y=24.
    const SEND_STRIP = [["quick", "QUICK"], ["dotdash", "DOT DASH"], ["emoji", "EMOJI"], ["back", "BACK"]];
    const OledSendStrip = ({ focus }) => (
      <OledPixels label={`Dot Dash send screen with the ${SEND_STRIP[focus][1]} picture in the middle`}>
        {[-1, 0, 1].map((k) => <OledIcon key={k} name={SEND_STRIP[(focus + k + 4) % 4][0]} x={52 + k * 40} y={0} />)}
        {fwText((128 - SEND_STRIP[focus][1].length * 6) / 2, 24, 1, SEND_STRIP[focus][1])}
      </OledPixels>
    );
    // sendHeader() in dot_dash_7_3.ino: "SEND TO: NAME", the name giving way first.
    const sendHeaderStr = (to, maxChars) => {
      const room = maxChars - 7 - 2;
      if (room < 3) return "SEND TO:";
      return "SEND TO: " + (to.length > room ? to.slice(0, room) : to);
    };
    // STATE_MESSAGES: the header, then the message in size 2 at (0,16).
    const OledSendTo = ({ to, item }) => (
      <OledPixels label={`Dot Dash send list, sending to ${to}, showing the message ${item}`}>
        {fwText(0, 0, 1, sendHeaderStr(to, 21))}
        {fwText(0, 16, 2, item)}
      </OledPixels>
    );
    // The receipt: "SENT!" size 2 at (35,0), "+n PTS!" size 1 at (30,20).
    const OledSent = ({ pts }) => (
      <OledPixels label={`Dot Dash screen showing SENT! and ${pts} point${pts === 1 ? '' : 's'} earned`}>
        {fwText(35, 0, 2, "SENT!")}
        {fwText(30, 20, 1, `+${pts} PTS!`)}
      </OledPixels>
    );
    // STATE_WRITE_MORSE. The strip of marks is right-anchored (126 minus its own
    // width), a dot is a radius-2 circle and a dash a 9x3 bar; the word being
    // written is size 2 at (0,16), the last nine characters of it. Mid-letter the
    // letter the taps spell sits in the next slot; otherwise the cursor does (a
    // 10x2 bar at y=30).
    const morseStripW = (seq) => {
      let w = 0, lastDot = true;
      for (const c of seq) { lastDot = c === '.'; w += lastDot ? 8 : 13; }
      return w ? w - (lastDot ? 3 : 4) : 0;
    };
    const OledMorse = ({ to, seq = '', word = '', preview = '' }) => {
      const stripX = 126 - morseStripW(seq);
      const header = sendHeaderStr(to, Math.min(21, Math.floor((stripX - 2) / 6)));
      const vis = word.length > 9 ? word.slice(-9) : word;
      const slotX = vis.length * 12;
      let sx = stripX;
      const marks = [...seq].map((c, i) => {
        const dot = c === '.';
        const m = dot ? <circle key={i} cx={sx + 2.5} cy="4.5" r="2.5" /> : <rect key={i} x={sx} y="3" width="9" height="3" />;
        sx += dot ? 8 : 13;
        return m;
      });
      return (
        <OledPixels label={`Dot Dash Morse screen, sending to ${to}${seq ? `, with ${seq.replace(/\./g, 'dot ').replace(/-/g, 'dash ').trim()} keyed so far` : ''}${word ? `, the message so far reading ${word}` : ''}`}>
          {fwText(0, 0, 1, header)}
          {marks}
          {vis && fwText(0, 16, 2, vis)}
          {seq ? fwText(slotX, 16, 2, preview) : <rect x={slotX} y="30" width="10" height="2" />}
        </OledPixels>
      );
    };
    // STATE_INBOX: sender in size 1 at (0,0), a white "NEW" tag at the right while
    // unread, and "1. message" in size 2 at (0,16).
    const OledInbox = ({ from, item, n = 1, isNew = true }) => (
      <OledPixels label={`Dot Dash INBOX showing message ${n} from ${from}: ${item}${isNew ? ', tagged NEW' : ''}`}>
        {fwText(0, 0, 1, from)}
        {isNew && <><rect x="104" y="0" width="24" height="9" />{fwText(107, 1, 1, "NEW", "#000")}</>}
        {fwText(0, 16, 2, `${n}. ${item}`)}
      </OledPixels>
    );
    // STATE_READING, the takeover when a message arrives: "FROM: name" in size 1
    // and the message in size 2 (it scrolls; this is a frame of it).
    const OledReading = ({ from, item }) => (
      <OledPixels label={`Dot Dash screen showing FROM: ${from} and ${item}`}>
        {fwText(0, 0, 1, `FROM: ${from}`)}
        {fwText(0, 16, 2, item)}
      </OledPixels>
    );
    // STATE_INBOX_REPLY.
    const OledReply = ({ name }) => (
      <OledPixels label={`Dot Dash screen asking REPLY TO: ${name}?`}>
        {fwText(0, 0, 1, "REPLY TO:")}
        {fwText(0, 14, 2, `${name}?`)}
      </OledPixels>
    );
    // sleepByChord().
    const OledSleeping = () => (
      <OledPixels label="Dot Dash screen saying SLEEPING, Press a button to wake it up">
        {fwText(0, 0, 1, "SLEEPING...")}
        {fwText(0, 16, 1, "Press a button")}
        {fwText(0, 24, 1, "to wake it up")}
      </OledPixels>
    );
    // lockedGameMenu(): the game and its price in size 1, the choice centred in size 2.
    const OledLocked = ({ game, cost, choice }) => (
      <OledPixels label={`Dot Dash locked game screen for ${game}, ${cost} points, showing ${choice}`}>
        {fwText(0, 0, 1, game)}
        {fwText(86, 0, 1, `${cost} PTS`)}
        {fwText(Math.max(0, (128 - choice.length * 12) / 2), 16, 2, choice)}
      </OledPixels>
    );
    // promptUnlock().
    const OledUnlock = ({ game, cost }) => (
      <OledPixels label={`Dot Dash screen asking UNLOCK ${game}? Cost ${cost} points, with YES chosen`}>
        {fwText(0, 0, 1, `UNLOCK ${game}?`)}
        {fwText(0, 8, 1, `Cost: ${cost} pts`)}
        {fwText(22, 16, 2, "< YES >")}
      </OledPixels>
    );
    // bedtimeShut().
    const OledBedtime = () => (
      <OledPixels label="Dot Dash screen saying BEDTIME! Arcade is sleeping. Back tomorrow morning">
        {fwText(40, 0, 1, "BEDTIME!")}
        {fwText((128 - 18 * 6) / 2, 12, 1, "Arcade is sleeping")}
        {fwText(0, 24, 1, "Back tomorrow morning")}
      </OledPixels>
    );
    const OledOne = ({ children }) => <div className="flex justify-center"><div className="w-full max-w-[220px]">{children}</div></div>;
    // Several screens in the order they appear, with an arrow between.
    const OledFlow = ({ children }) => (
      <div className="flex flex-col items-center gap-1">
        {React.Children.toArray(children).map((k, i) => (
          <React.Fragment key={i}>{i > 0 && <DownArrow />}<div className="w-full max-w-[176px]">{k}</div></React.Fragment>
        ))}
      </div>
    );
    // A plain label / value card for rules that are a list rather than a screen.
    const RuleTable = ({ label, rows }) => (
      <div role="img" aria-label={label} className="w-full max-w-[220px] mx-auto bg-sunken border border-rule rounded-control divide-y divide-rule">
        {rows.map(([k, v]) => (
          <div key={k} aria-hidden="true" className="flex items-center justify-between px-3 py-1.5 text-sm">
            <span className="font-device text-ink">{k}</span>
            <span className="font-bold text-ink">{v}</span>
          </div>
        ))}
      </div>
    );

    // Small generic mocks of the parent app, from brand tokens only -- pictures,
    // not controls (nothing focusable, hidden from assistive tech under one label).
    const AppShot = ({ label, children }) => (
      <div role="img" aria-label={label} className="w-full max-w-[260px] mx-auto bg-ground border border-rule rounded-card p-2 text-left select-none">
        <div aria-hidden="true" className="space-y-2">{children}</div>
      </div>
    );
    const AppField = ({ value, placeholder, mono = true }) => (
      <div className={`flex-1 min-w-0 bg-sunken border border-rule rounded-control px-2.5 py-1.5 text-xs truncate ${value ? 'text-ink' : 'text-muted'} ${mono && value ? 'font-device' : ''}`}>{value || placeholder}</div>
    );
    const AppBtn = ({ children, quiet = false }) => (
      <div className={`shrink-0 text-xs font-bold rounded-control px-3 py-1.5 ${quiet ? 'bg-card border border-rule text-ink' : 'bg-accent text-accent-ink'}`}>{children}</div>
    );
    const AppSectionRow = ({ icon, title, sub, open }) => (
      <div className={`flex items-center justify-between p-2.5 bg-sunken border border-rule ${open ? 'rounded-t-card' : 'rounded-card'}`}>
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-10 h-10 rounded-full bg-accent text-accent-ink flex items-center justify-center shrink-0">{icon}</div>
          <div className="min-w-0">
            <div className="font-bold text-ink text-sm leading-tight">{title}</div>
            <div className="text-[11px] text-muted">{sub}</div>
          </div>
        </div>
        <svg viewBox="0 0 24 24" className={`w-4 h-4 text-muted shrink-0 ml-2 ${open ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
      </div>
    );
    const AppCallSigns = () => (
      <AppShot label="The Settings tab of the app, showing a base call sign DAD0612 and an Active Dot Dash MAYA0412">
        <div className="bg-card border border-rule rounded-card p-2.5">
          <div className="text-[10px] font-bold uppercase text-muted">Your base call sign</div>
          <div className="font-device text-ink">DAD0612</div>
        </div>
        <div className="bg-card border border-rule rounded-card p-2.5 flex items-center justify-between">
          <div className="text-[10px] font-bold uppercase text-muted">Active Dot Dash</div>
          <div className="bg-sunken border border-rule rounded-control px-2 py-0.5 text-xs font-bold text-ink">MAYA0412</div>
        </div>
      </AppShot>
    );
    const AppFriendsPanel = () => (
      <AppShot label="The Friends section of the app's Settings tab: a Call sign box beside an Add button, and MAYA0412 newly added at the top of the friends list above your own call sign">
        <div>
          <AppSectionRow icon={<Users className="w-5 h-5"/>} title="Friends" sub="2 friends" open />
          <div className="bg-card border border-t-0 border-rule rounded-b-card p-2.5 space-y-2">
            <div className="flex gap-2"><AppField placeholder="Call sign" /><AppBtn>Add</AppBtn></div>
            <div className="space-y-1.5">
              <div className="bg-sunken border border-rule rounded-control px-2.5 py-1.5 text-xs font-bold text-ink font-device">MAYA0412</div>
              <div className="bg-sunken border border-rule rounded-control px-2.5 py-1.5 text-xs font-bold text-ink font-device">DAD0612 <span className="text-[10px] text-muted font-normal font-body">(You)</span></div>
            </div>
          </div>
        </div>
      </AppShot>
    );
    const AppRequestCard = () => (
      <AppShot label="A New contact request card in the app's Log tab: MAYA sent a message to ARTHUR but is not on their friends list, with Add to Friends and Ignore buttons">
        <div className="bg-card rounded-card p-3 border border-rule border-l-[3px] border-l-accent">
          <div className="flex items-center gap-1.5 mb-1.5 text-accent font-bold text-xs"><UserPlus className="w-4 h-4" /><span>New contact request</span></div>
          <p className="text-ink text-xs leading-snug mb-2"><span className="font-device">MAYA</span> sent a message to <span className="font-device">ARTHUR</span>, but isn't on their friends list. Add them to Friends?</p>
          <div className="flex gap-2">
            <div className="flex-1 bg-accent text-accent-ink text-xs font-bold text-center rounded-control py-1.5">Add to Friends</div>
            <div className="flex-1 bg-card border border-rule text-ink text-xs font-bold text-center rounded-control py-1.5">Ignore</div>
          </div>
        </div>
      </AppShot>
    );
    const AppLinkForm = () => (
      <AppShot label="The Add someone by link form in the app: a name box with GRANDMA typed in, and Cancel and Add buttons">
        <div className="bg-sunken border border-rule rounded-control p-2.5 space-y-2">
          <div className="font-bold text-ink text-xs flex items-center"><LinkIcon className="w-4 h-4 text-accent mr-1.5" />Add someone by link</div>
          <div className="flex"><AppField value="GRANDMA" mono={false} /></div>
          <div className="flex gap-2">
            <div className="flex-1 bg-card border border-rule text-muted text-xs font-bold text-center rounded-control py-1.5">Cancel</div>
            <div className="flex-1 bg-accent text-accent-ink text-xs font-bold text-center rounded-control py-1.5">Add</div>
          </div>
        </div>
      </AppShot>
    );
    const AppLinkInvite = () => (
      <AppShot label="The app offering a Send GRANDMA their link button and a Copy button, and a friends row for GRANDMA saying Link not opened yet">
        <div className="bg-sunken border border-rule rounded-control p-2.5 space-y-2">
          <div className="text-xs text-ink leading-snug">Now send GRANDMA their link from your phone.</div>
          <div className="flex gap-2"><div className="flex-1 min-w-0 bg-accent text-accent-ink text-xs font-bold text-center rounded-control py-1.5 truncate">Send GRANDMA their link</div><AppBtn quiet>Copy</AppBtn></div>
        </div>
        <div className="bg-sunken border border-rule rounded-control px-2.5 py-1.5">
          <div className="flex items-center text-xs font-bold text-ink"><LinkIcon className="w-4 h-4 text-accent mr-1.5" />GRANDMA</div>
          <div className="text-[11px] text-warn">Link not opened yet</div>
        </div>
      </AppShot>
    );
    const AppWifiCard = () => (
      <AppShot label="The Wi-Fi Networks section of the app's Settings tab, open, with a WiFi Disconnected? button at the top">
        <div>
          <AppSectionRow icon={<Wifi className="w-5 h-5"/>} title="Wi-Fi Networks" sub="2 networks saved" open />
          <div className="bg-card border border-t-0 border-rule rounded-b-card p-2.5 space-y-1.5">
            <div className="inline-block text-xs font-bold text-accent-ink bg-accent rounded-full px-3 py-1.5">WiFi Disconnected?</div>
            <p className="text-[11px] text-muted leading-snug">Save up to 5 networks. The device picks whichever it finds.</p>
          </div>
        </div>
      </AppShot>
    );
    const AppWifiChoose = () => (
      <AppShot label="The app's Wi-Fi chooser: a list of networks with Home Wi-Fi selected, a password box, and a Connect button">
        <div className="bg-sunken border border-rule rounded-control divide-y divide-rule">
          {[["Home Wi-Fi", true], ["Neighbor 5G", false], ["Other network…", false]].map(([n, on]) => (
            <div key={n} className="flex items-center justify-between px-2.5 py-1.5 text-xs text-ink">
              <span className={on ? 'font-bold' : ''}>{n}</span>{on && <span className="w-2.5 h-2.5 rounded-full bg-accent" />}
            </div>
          ))}
        </div>
        <div className="flex"><AppField value={"••••••••"} mono={false} /></div>
        <div className="bg-accent text-accent-ink text-xs font-bold text-center rounded-control py-2">Connect</div>
      </AppShot>
    );

    // ---------------------------------------------------------------------
    // The slide deck: the Back / Next row, tappable dots, swipe and arrow keys.
    // Shared by the Wi-Fi flows and the Tutorials tab, so there is one
    // implementation of the navigation.
    //
    // Arrow keys: any number of decks can be mounted at once (every open
    // tutorial is one), but only ONE window listener exists, and it steers one
    // deck -- the one last opened or last touched. Closing a deck hands the keys
    // to the one before it.
    // ---------------------------------------------------------------------
    const deckKeys = { stack: [] };
    function deckKeyHandler(e) {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '') || e.metaKey || e.ctrlKey || e.altKey) return;
      const top = deckKeys.stack[deckKeys.stack.length - 1];
      if (!top) return;
      if (e.key === 'ArrowRight') top.step(1);
      else if (e.key === 'ArrowLeft') top.step(-1);
    }
    // Returns claim(): make this deck the one the arrow keys steer.
    function useDeckKeys(step) {
      const me = useRef(null);
      if (!me.current) me.current = { step };
      me.current.step = step;
      useEffect(() => {
        const d = me.current;
        deckKeys.stack.push(d);
        if (deckKeys.stack.length === 1) window.addEventListener('keydown', deckKeyHandler);
        return () => {
          deckKeys.stack = deckKeys.stack.filter((x) => x !== d);
          if (!deckKeys.stack.length) window.removeEventListener('keydown', deckKeyHandler);
        };
      }, []);
      return () => {
        const st = deckKeys.stack, i = st.indexOf(me.current);
        if (i >= 0 && i !== st.length - 1) { st.splice(i, 1); st.push(me.current); }
      };
    }

    // slides: [{ eyebrow, head, body, pic, see, tip }]. A tip may be a function
    // of go(k), for a tip that links back to another slide. minH reserves height
    // (the Wi-Fi onboarding keeps its own; the Tutorials tab does not, so an
    // open section is never padded with empty space).
    function Slides({ slides, onDone, doneLabel = 'Done', minH = '', cardClass = '' }) {
      const [cur, setCur] = useState(0);
      const touch = useRef(null);
      const n = slides.length;
      const go = (k) => setCur(Math.max(0, Math.min(n - 1, k)));
      const claim = useDeckKeys((d) => setCur((c) => Math.max(0, Math.min(n - 1, c + d))));
      const s = slides[cur];
      const last = cur === n - 1;
      // Swipe: a mostly-horizontal drag of 50px or more.
      const onTouchStart = (e) => { const t = e.touches[0]; touch.current = { x: t.clientX, y: t.clientY }; };
      const onTouchEnd = (e) => {
        const st = touch.current; touch.current = null;
        if (!st) return;
        const t = e.changedTouches[0];
        const dx = t.clientX - st.x, dy = t.clientY - st.y;
        if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        go(cur + (dx < 0 ? 1 : -1));
      };
      return (
        <div className="text-left" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd} onPointerDownCapture={claim} onFocusCapture={claim}>
          <div className={`${minH} ${cardClass}`.trim() || undefined}><SlideCard s={{ ...s, tip: typeof s.tip === 'function' ? s.tip(go) : s.tip }} /></div>
          <div className="flex justify-center mb-2">
            {slides.map((_, k) => (
              <button key={k} onClick={() => go(k)} aria-label={`Go to step ${k + 1} of ${n}`} aria-current={k === cur ? 'step' : undefined} className="w-9 h-11 flex items-center justify-center">
                <span className={`w-2.5 h-2.5 rounded-full ${k === cur ? 'bg-accent' : 'bg-rule'}`} />
              </button>
            ))}
          </div>
          <div className="flex gap-3">
            <button onClick={() => go(cur - 1)} disabled={cur === 0} className="w-1/3 bg-card text-ink font-bold py-4 rounded-control border border-rule disabled:opacity-40">Back</button>
            <button onClick={() => last ? onDone && onDone() : go(cur + 1)} className="w-2/3 bg-accent text-accent-ink font-bold py-4 rounded-control">{last ? doneLabel : 'Next'}</button>
          </div>
        </div>
      );
    }

    // Web-only Wi-Fi setup (OnboardingWizard, WIFI_INSTRUCT). The iOS app runs
    // DeviceWifiSetup instead. One slide per place the user is looking.
    function WifiSetupSlides({ onDone, doneLabel, paired = false, compact = false }) {
      const endLabel = doneLabel || (paired ? 'Done' : 'Continue');
      const b = (t) => <strong className="font-bold">{t}</strong>;
      const slides = [
        { eyebrow: "On the Dot Dash", head: "Open Wi-Fi setup",
          body: <>Press {b("SELECT")} (front button) until you see TOOLS. Then press {b("ENTER")} (top button) twice.</>,
          pic: <OpenSetupMocks />,
          see: "The screen says WI-FI SETUP." },
        { eyebrow: "On your phone", head: "Join “Dot Dash Setup”",
          body: <>Open your phone's Wi-Fi settings and tap {b("Dot Dash Setup")}. There's no password.</>,
          pic: <div className="flex justify-center"><PhoneWifiList /></div>,
          see: "Your phone may say “No internet”. That's expected.",
          tip: "Don't see it? Turn your phone's Wi-Fi off and on." },
        { eyebrow: "In the pop-up", head: paired ? "Choose the new Wi-Fi" : "Enter your home Wi-Fi",
          body: <>A setup page opens by itself. {paired ? "Pick your new Wi-Fi network" : "Pick your home Wi-Fi"}, type its password, choose your timezone, and tap {b("Connect & Restart")}.</>,
          pic: <PortalMock />,
          see: "The page says Setup Complete.",
          tip: "Nothing popped up? Open a browser and go to 192.168.4.1." },
        { eyebrow: "On the Dot Dash", head: "Check for the Wi-Fi symbol",
          body: <>The Dot Dash restarts, and its {paired ? "clock" : "home"} screen shows the Wi-Fi symbol in the upper right.</>,
          pic: <div className="flex justify-center"><div className="w-full max-w-[176px]"><OledOnline clock={paired} /></div></div>,
          tip: (go) => <>Don't see the Wi-Fi symbol? Go back and <button onClick={() => go(0)} className="text-accent font-bold underline">try again</button>.</> },
        { eyebrow: "Back here", head: "Come back and continue",
          body: <>Your phone rejoins your own Wi-Fi. Return to this page and tap {endLabel}.</> },
      ];
      return <Slides slides={slides} onDone={onDone} doneLabel={endLabel} minH={compact ? '' : 'min-h-[24rem]'} cardClass={compact ? 'mb-3' : ''} />;
    }

    // ---------------------------------------------------------------------
    // The Tutorials tab. Every tutorial is a slide deck, in the same format as
    // the Wi-Fi setup: where you are looking, a short headline, one or two
    // sentences, a picture, and what you'll see. Every screen picture is drawn
    // from the firmware that draws it (Icons.h, dot_dash_7_3.ino, Arcade.ino,
    // Helpers.ino); a slide with no picture is one with no screen to show.
    // ---------------------------------------------------------------------
    const Bd = ({ children }) => <strong className="font-bold">{children}</strong>;

    const SEND_QUICK_SLIDES = [
      { eyebrow: "On the Dot Dash", head: "Open FRIENDS",
        body: <>Press <Bd>SELECT</Bd> (front button) until you see FRIENDS. Then press <Bd>ENTER</Bd> (top button).</>,
        pic: <OledOne><OledMenu icon="friends" label="FRIENDS" /></OledOne>,
        see: "A friend's name." },
      { eyebrow: "On the Dot Dash", head: "Pick a friend",
        body: <>Press <Bd>SELECT</Bd> to step through your friends. Press <Bd>ENTER</Bd> on the one you want to message.</>,
        pic: <OledOne><OledFriend name="MAYA" online /></OledOne>,
        see: "Pictures in a row, with a name under the middle one.",
        tip: "A blinking dot means that friend's Dot Dash is online. In any list, hold SELECT for a moment to jump to BACK. NO SIGNAL! means your Dot Dash isn't on Wi-Fi." },
      { eyebrow: "On the Dot Dash", head: "Choose QUICK",
        body: <>Press <Bd>SELECT</Bd> until the speech bubble is in the middle and says QUICK. Press <Bd>ENTER</Bd>.</>,
        pic: <OledOne><OledSendStrip focus={0} /></OledOne>,
        see: "A message, with SEND TO and your friend's name above it.",
        tip: "The other pictures: dot and dash is DOT DASH (Morse code), the smiley is EMOJI, and the arrow is BACK. EMOJI sends faces like :) from a built-in list." },
      { eyebrow: "On the Dot Dash", head: "Pick a message and send",
        body: <>Press <Bd>SELECT</Bd> to browse the messages. Press <Bd>ENTER</Bd> to send the one on the screen.</>,
        pic: <OledFlow><OledSendTo to="MAYA" item="HELLO!" /><OledSent pts={1} /></OledFlow>,
        see: "SENT!, then back to the clock.",
        tip: "You can add new pre-written messages in the app, under Settings > Quick Messages." },
    ];

    const DOT_DASH_MODE_SLIDES = [
      { eyebrow: "On the Dot Dash", head: "Choose DOT DASH",
        body: <>Open FRIENDS and pick a friend. Press <Bd>SELECT</Bd> until the dot and dash picture is in the middle, then press <Bd>ENTER</Bd>.</>,
        pic: <OledOne><OledSendStrip focus={1} /></OledOne>,
        see: "SEND TO and your friend's name, and a blinking cursor." },
      { eyebrow: "On the Dot Dash", head: "Tap out a letter",
        body: <>Tap <Bd>SELECT</Bd> for a dot. Hold it a little longer for a dash. A letter is a few dots and dashes in a row.</>,
        pic: <OledOne><OledMorse to="MAYA" seq=".-" preview="A" /></OledOne>,
        see: "Your dots and dashes at the top right, and the letter they spell blinking below.",
        tip: "Not sure of a letter's code? TRAIN on the main menu teaches them. The Dot Dash also learns how fast you tap." },
      { eyebrow: "On the Dot Dash", head: "Lock in the letter",
        body: <>Press <Bd>ENTER</Bd> to lock the letter in. Press ENTER again with no dots or dashes keyed to add a space.</>,
        pic: <OledOne><OledMorse to="MAYA" word="A" /></OledOne>,
        see: "The letter stays, and the cursor moves along.",
        tip: "Made a mistake? Tap ENTER twice quickly to delete the last letter." },
      { eyebrow: "On the Dot Dash", head: "Hold ENTER to send",
        body: <>When the message is ready, press and hold <Bd>ENTER</Bd> until the screen says SENT!. Then let go.</>,
        pic: <OledFlow><OledMorse to="MAYA" word="HI" /><OledSent pts={2} /></OledFlow>,
        see: "SENT!, then back to the clock." },
    ];

    const GET_MESSAGE_SLIDES = [
      { eyebrow: "On the Dot Dash", head: "A message arrives",
        body: <>An awake Dot Dash lights up and shows who it's from. A quick message scrolls across the screen, and a Dot Dash message plays out letter by letter in beeps and light.</>,
        pic: <OledOne><OledReading from="MAYA" item="HELLO!" /></OledOne> },
      { eyebrow: "On the Dot Dash", head: "Reply or move on",
        body: <>Press any button and the Dot Dash asks if you want to reply. Press <Bd>ENTER</Bd> to reply, or <Bd>SELECT</Bd> to go back to the clock.</>,
        pic: <OledOne><OledReply name="MAYA" /></OledOne>,
        tip: "A reply to a message less than a day old earns 3 points." },
      { eyebrow: "On the Dot Dash", head: "Read it later in INBOX",
        body: <>Press <Bd>SELECT</Bd> until you see INBOX, then press <Bd>ENTER</Bd>. SELECT steps through your messages, newest first. ENTER on one lets you reply.</>,
        pic: <OledFlow><OledMenu icon="envelope" label="INBOX" /><OledInbox from="MAYA" item="HELLO!" /></OledFlow>,
        see: "A NEW tag on messages you haven't read.",
        tip: "The Dot Dash keeps your 10 newest messages." },
      { eyebrow: "On the Dot Dash", head: "Put it to sleep",
        body: <>Hold <Bd>SELECT</Bd> and <Bd>ENTER</Bd> together for 2 seconds to put the Dot Dash to sleep. Press either button to wake it.</>,
        pic: <OledOne><OledSleeping /></OledOne>,
        tip: "It also goes to sleep by itself after an hour with no button pressed." },
      { eyebrow: "While it sleeps", head: "It plays a melody",
        body: <>A sleeping Dot Dash with an unread message plays a short melody when the message arrives, again 3, 6 and 30 minutes later, and then once an hour.</>,
        tip: "It stays quiet from 8pm to 7am, and plays in the morning if a message is still waiting. Reading the message stops it." },
    ];

    const ADD_FRIEND_SLIDES = [
      { eyebrow: "In the app", head: "Get their call sign",
        body: <>Ask your friend for their Dot Dash's call sign: a name and a four-digit birthday, like <Bd>MAYA0412</Bd>. They'll find it in the Settings tab of their app.</>,
        pic: <AppCallSigns /> },
      { eyebrow: "In the app", head: "Add it to Friends",
        body: <>Open the <Bd>Settings</Bd> tab and tap <Bd>Friends</Bd>. Type the call sign, like MAYA0412, and tap <Bd>Add</Bd>.</>,
        pic: <AppFriendsPanel />,
        see: "The new friend at the top of the list.",
        tip: "The app can't tell if a call sign is real, so check the spelling. A Dot Dash holds up to 20 friends, and you count as one of them." },
      { eyebrow: "On the Dot Dash", head: "Find them in FRIENDS",
        body: <>Your Dot Dash plays a short rising chime when its list updates. Press <Bd>SELECT</Bd> until FRIENDS, then <Bd>ENTER</Bd>.</>,
        pic: <OledOne><OledFriend name="MAYA" /></OledOne>,
        see: "The new friend first, with just their name and no numbers.",
        tip: "No chime? The Dot Dash may be asleep or offline. It updates the next time it connects." },
      { eyebrow: "On their Dot Dash", head: "They add you back",
        body: <>Adding a friend works one way. Until they add your call sign too, a message from you reaches them as a friend request, not as your message.</>,
        pic: <OledOne><OledReading from="Friend Request" item="DAD0612" /></OledOne> },
      { eyebrow: "In the app", head: "Approve a request",
        body: <>It works the same way for you. When someone you haven't added messages your Dot Dash, the <Bd>Log</Bd> tab shows a <Bd>New contact request</Bd>. Tap <Bd>Add to Friends</Bd> to accept, or <Bd>Ignore</Bd>.</>,
        pic: <AppRequestCard />,
        tip: "Only the app can add a friend. The Dot Dash shows the request, but can't answer it." },
      { eyebrow: "In the app", head: "Add someone by link",
        body: <>For someone without a Dot Dash: under <Bd>Friends</Bd>, tap <Bd>Add someone by link</Bd>, type their name, and tap <Bd>Add</Bd>.</>,
        pic: <AppLinkForm />,
        tip: "They need no app or account. The link opens a chat in their browser, and they can get a message on their phone when you write." },
      { eyebrow: "In the app", head: "Send them their link",
        body: <>Tap <Bd>Send GRANDMA their link</Bd>, with the name you typed, and send it from your own phone.</>,
        pic: <AppLinkInvite />,
        see: "Link not opened yet, then Connected by link once they connect.",
        tip: "The link works on one device only. If it gets lost, tap Send a new link. On the Dot Dash they appear in FRIENDS like any other friend, without the four numbers." },
    ];

    const POINTS_SLIDES = [
      { eyebrow: "On the Dot Dash", head: "Your points",
        body: <>Sending messages earns points, and points unlock arcade games. Your total is the number in the box at the top left of the clock.</>,
        pic: <OledOne><OledOnline clock pts={12} /></OledOne>,
        tip: "You can see each Dot Dash's points total in the app, in the Settings tab." },
      { eyebrow: "On the Dot Dash", head: "Send to earn",
        body: <>A quick or emoji message earns 1 point. A Dot Dash message earns 2 points when it uses at least 3 different letters, and 1 point otherwise.</>,
        pic: <OledOne><OledSent pts={2} /></OledOne>,
        tip: "Up to 5 sent messages a day earn points, and 2 per friend. Wait about 30 seconds between them. Sending the same message to the same friend twice in a row earns once." },
      { eyebrow: "On the Dot Dash", head: "Reply for 3 points",
        body: <>Replying to a message earns 3 points, the most of any way. It has to be less than a day old, and each message pays once.</>,
        pic: <OledOne><OledReply name="MAYA" /></OledOne>,
        tip: "Up to 5 replies a day earn points. There's no limit per friend and no wait between replies. Messages top out at 25 points a day." },
      { eyebrow: "On the Dot Dash", head: "Finish a timer",
        body: <>Open TIMER and run one. When it ends, the points can be approved in the app: 1 for under 15 minutes, 2 for 15 to 29, and 3 for 30 or more.</>,
        pic: <OledOne><OledMenu icon="timer" label="TIMER" /></OledOne>,
        tip: "The request shows up in the Log tab of the app." },
      { eyebrow: "On the Dot Dash", head: "What games cost",
        body: <>Open ARCADE. Each game's price is in the top right of its row. Games you play against a friend, LEADERS and TRAIN are always free.</>,
        pic: <RuleTable label="Arcade prices in points: Counter 2, Bird 4, Jumper 6, Dasher 8, Defender 10" rows={[["COUNTER", "2 pts"], ["BIRD", "4 pts"], ["JUMPER", "6 pts"], ["DASHER", "8 pts"], ["DEFENDER", "10 pts"]]} /> },
      { eyebrow: "On the Dot Dash", head: "Demo, then unlock",
        body: <>On a locked game, <Bd>SELECT</Bd> switches between DEMO?, UNLOCK? and BACK, and <Bd>ENTER</Bd> chooses. DEMO? plays 15 seconds free. UNLOCK? asks YES or NO.</>,
        pic: <OledFlow><OledLocked game="JUMPER" cost={6} choice="UNLOCK?" /><OledUnlock game="JUMPER" cost={6} /></OledFlow>,
        see: "SELECT switches between NO and YES. YES spends the points and opens the game.",
        tip: "Not enough points? The Dot Dash says so and spends nothing." },
      { eyebrow: "On the Dot Dash", head: "Games lock again",
        body: <>A game you unlock stays open for the rest of that day, then locks again. The arcade and TRAIN also close from 8pm to 7am.</>,
        pic: <OledOne><OledBedtime /></OledOne>,
        tip: "In the app, under Settings > Arcade, you can turn the arcade off, allow play without points, or allow play after 8pm." },
    ];

    // Changing Wi-Fi. On the web it is the same deck as the setup wizard, in its
    // paired form. On iOS the app does the joining and the form-filling itself,
    // so the slides say where to start it and what the app will do.
    const WIFI_NATIVE_SLIDES = [
      { eyebrow: "On the Dot Dash", head: "Open Wi-Fi setup",
        body: <>Press <Bd>SELECT</Bd> (front button) until you see TOOLS. Then press <Bd>ENTER</Bd> (top button) twice.</>,
        pic: <OpenSetupMocks />,
        see: "The screen says WI-FI SETUP." },
      { eyebrow: "In the app", head: "Tap WiFi Disconnected?",
        body: <>Open the <Bd>Settings</Bd> tab, then <Bd>Wi-Fi Networks</Bd>, and tap <Bd>WiFi Disconnected?</Bd>. Tap <Bd>Next</Bd>.</>,
        pic: <AppWifiCard />,
        see: "iOS asks to join Dot Dash Setup. Tap Join.",
        tip: "If it asks about devices on your local network, tap Allow." },
      { eyebrow: "In the app", head: "Choose the new Wi-Fi",
        body: <>Pick your network, type its password, and tap <Bd>Connect</Bd>. The app does the rest and brings your phone back to your own Wi-Fi.</>,
        pic: <AppWifiChoose />,
        see: "Connected, once your Dot Dash is back online." },
      { eyebrow: "On the Dot Dash", head: "Check for the Wi-Fi symbol",
        body: <>The Dot Dash restarts, and its clock screen shows the Wi-Fi symbol in the upper right.</>,
        pic: <OledOne><OledOnline clock /></OledOne> },
    ];

    function TutorialsView() {
      const [openSet, setOpenSet] = useState({});
      const toggle = (i) => {
        setOpenSet(prev => ({ ...prev, [i]: !prev[i] }));
      };
      // Symbol shown in each tutorial's collapsible title bar.
      const titleIcon = (name) => {
        if (name === 'env') return <svg viewBox="0 0 24 24" className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><polyline points="3 7 12 13 21 7"/></svg>;
        if (name === 'morse') return <svg viewBox="0 0 24 24" className="w-6 h-6" fill="currentColor"><circle cx="5" cy="12" r="2.6"/><rect x="10" y="9.4" width="11" height="5.2" rx="2.6"/></svg>;
        if (name === 'joystick') return <svg viewBox="0 0 24 24" className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="5" r="2.6"/><line x1="12" y1="7.6" x2="12" y2="15"/><path d="M7 20 L9 15 L15 15 L17 20 Z"/></svg>;
        if (name === 'rss') return <svg viewBox="0 0 24 24" className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="5" cy="19" r="1.9" fill="currentColor" stroke="none"/><path d="M5 13 A 6 6 0 0 1 11 19"/><path d="M5 9 A 10 10 0 0 1 15 19"/></svg>;
        if (name === 'bell') return <Bell className="w-6 h-6" />;
        if (name === 'friend') return <UserPlus className="w-6 h-6" />;
        return null;
      };

      const native = isNativeApp();
      const tutorials = [
        { title: "Adding a Friend", icon: "friend", slides: ADD_FRIEND_SLIDES },
        { title: "Sending a Quick Message", icon: "env", slides: SEND_QUICK_SLIDES },
        { title: "Dot Dash Mode", icon: "morse", slides: DOT_DASH_MODE_SLIDES },
        { title: "Getting a Message", icon: "bell", slides: GET_MESSAGE_SLIDES },
        { title: "How Points Work", icon: "joystick", slides: POINTS_SLIDES },
        { title: "Changing Wi-Fi Networks", icon: "rss",
          intro: "Your Dot Dash remembers up to five Wi-Fi networks and joins whichever it finds, so old ones are kept. Going somewhere new? You can also add networks ahead of time in Settings > Wi-Fi Networks.",
          slides: native ? WIFI_NATIVE_SLIDES : null },
      ];

      return (
        <div className="space-y-6 px-2">
          <h1 className="font-device text-[26px] mb-4">Tutorials</h1>

          <div className="space-y-3">
            {tutorials.map((tut, i) => {
              const isOpen = !!openSet[i];
              const close = () => setOpenSet(prev => ({ ...prev, [i]: false }));
              return (
                <div key={i} className="bg-card rounded-card border border-rule overflow-hidden">
                  <button onClick={() => toggle(i)} aria-expanded={isOpen} className="w-full flex items-center justify-between px-5 py-4 text-left active:bg-sunken transition-colors">
                    <span className="flex items-center gap-2.5 min-w-0">
                      {tut.icon && <span className="text-accent shrink-0">{titleIcon(tut.icon)}</span>}
                      <span className="font-bold text-lg text-ink">{tut.title}</span>
                    </span>
                    <svg viewBox="0 0 24 24" className={`w-5 h-5 text-muted shrink-0 ml-3 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
                  </button>

                  {isOpen && (
                    <div className="px-4 pb-4">
                      {tut.intro && <p className="text-sm text-muted leading-relaxed mb-4">{tut.intro}</p>}
                      {tut.slides
                        ? <Slides slides={tut.slides} onDone={close} doneLabel="Done" cardClass="mb-3" />
                        : <WifiSetupSlides paired compact doneLabel="Done" onDone={close} />}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    // The one component both halves of the bundle were meant to share. It is
    // handed to ContactApp through `ui`, which until now could not use it
    // because it was hard-coded to blue-500 and gray-400; on tokens it is the
    // same object on both surfaces.
    // --alert, not --danger: an unread count is the "unread badge" role, and
    // an unanswered message is not an error. 44px minimum target.
    function TabButton({ icon, label, active, onClick, badge }) {
      return (
        <button onClick={onClick} aria-current={active ? 'page' : undefined}
          aria-label={badge > 0 ? `${label}, ${badge} unread` : label}
          className={`relative flex flex-col items-center justify-center w-[60px] min-h-[44px] space-y-1 transition-colors ${active ? 'text-accent' : 'text-muted'}`}>
          <div className={`${active ? 'scale-110' : 'scale-100'} transition-transform duration-200`}>
            {icon}
          </div>
          {badge > 0 && (
            <span aria-hidden="true" className="absolute top-[-4px] right-[8px] min-w-[18px] h-[18px] px-1 flex items-center justify-center bg-alert text-alert-ink text-[11px] font-bold rounded-full">
              {badge > 9 ? '9+' : badge}
            </span>
          )}
          <span className="text-[11px] font-bold">{label}</span>
        </button>
      );
    }

    // ==============================================
    //        ROOT: account holder, or contact mode
    // ==============================================
    // The iOS app is two things. Signed in, it is the account holder's app.
    // Opened from a chat link (dotdashdevice.com/c/..., a Universal Link), or by
    // someone whose only use for it is chatting, it is contact mode
    // (ContactApp.jsx): no account, just the chats those links connect.
    // Contact mode is native only -- on the web the chat page does that job.
    // VITE_CONTACT_PREVIEW=1 (local preview builds only, never shipped) lets a
    // desktop browser enter contact mode with ?contact, and open a link with
    // ?contact&link=<token>, to check it without an iPhone.
    const CONTACT_PREVIEW = import.meta.env.VITE_CONTACT_PREVIEW === '1' && new URLSearchParams(location.search).has('contact');

    function Root() {
      const native = isNativeApp() || CONTACT_PREVIEW;
      const [mode, setMode] = useState(null);           // 'owner' | 'contact'
      const [incoming, setIncoming] = useState(null);   // { token | chat, n } from a link or notification tap
      const [ownerSignedIn, setOwnerSignedIn] = useState(false);
      const [ownerEntry, setOwnerEntry] = useState(false);   // came from contact mode's "I have a Dot Dash"

      // First answer from Firebase decides the opening screen, unless a link or
      // notification already chose contact mode.
      useEffect(() => onAuthStateChanged(auth, (u) => {
        setOwnerSignedIn(!!u);
        setMode((m) => m ?? (!u && native && savedContactChats().some((c) => c.claim) ? 'contact' : 'owner'));
      }), []);  // eslint-disable-line react-hooks/exhaustive-deps

      useEffect(() => {
        if (CONTACT_PREVIEW) {
          const token = new URLSearchParams(location.search).get('link');
          setMode('contact');
          if (token) setIncoming({ token, n: Date.now() });
          return;
        }
        if (!native) return;
        const handles = [];
        let gone = false;
        (async () => {
          try {
            const { App: CapApp } = await import('@capacitor/app');
            const onUrl = (url) => {
              const token = /\/c\/([A-Za-z0-9_-]{32})/.exec(url || '')?.[1];
              if (token) { setMode('contact'); setIncoming({ token, n: Date.now() }); }
            };
            const launch = await CapApp.getLaunchUrl();   // a cold start from a link
            if (launch?.url) onUrl(launch.url);
            const h = await CapApp.addListener('appUrlOpen', (e) => onUrl(e.url));
            if (gone) h.remove(); else handles.push(h);
          } catch (e) {}
          try {
            // Contact notifications carry kind 'contact' and the chat's id; the
            // account holder's own notifications are handled inside App.
            const { FirebaseMessaging } = await import('@capacitor-firebase/messaging');
            const h = await FirebaseMessaging.addListener('notificationActionPerformed', (event) => {
              const d = event?.notification?.data || {};
              if (d.kind === 'contact' && d.chat) { setMode('contact'); setIncoming({ chat: d.chat, n: Date.now() }); }
            });
            if (gone) h.remove(); else handles.push(h);
          } catch (e) {}
        })();
        return () => { gone = true; handles.forEach((h) => { try { h.remove(); } catch (e) {} }); };
      }, []);  // eslint-disable-line react-hooks/exhaustive-deps

      if (!mode) return null;
      // Switching by hand forgets the last link/notification, so contact mode
      // opens on the inbox rather than replaying it.
      // Connect borrows the account-holder app's own tab bar and icons, so the
      // two sides of the app look like one.
      if (mode === 'contact') return <ContactApp incoming={incoming} ownerSignedIn={ownerSignedIn}
        ui={{ TabButton, MessageCircle, SettingsIcon, Send, Trash2, Plus, Bell, ArrowLeft }}
        onExit={() => { setIncoming(null); setOwnerEntry(true); setMode('owner'); }}
        onWelcome={() => { setIncoming(null); setOwnerEntry(false); setMode('owner'); }} />;
      return <App ownerEntry={ownerEntry} onContactMode={native ? () => { setIncoming(null); setMode('contact'); } : null} />;
    }

    const root = createRoot(document.getElementById('root'));
    root.render(<Root />);
  