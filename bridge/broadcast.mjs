// Send one email to the whole mailing list, slowly, over hours rather than in a burst.
//
// The list lives in Resend (the "Website" audience; see signup.mjs). A Resend
// Broadcast would send to all of it at once, and a young sending domain that
// suddenly emails a few hundred people is exactly what spam filters punish.
// This sends the same email one person at a time, spread evenly (with jitter)
// over a window, so the domain's volume ramps up the way a real sender's does.
//
// It runs ON THE DROPLET, beside signup.mjs, because that is where the key and
// the unsubscribe secret live. Nothing here needs a secret in git or on a laptop.
//
//   node broadcast.mjs                        dry run: list, order, schedule, sample
//   node broadcast.mjs --test you@example.com one copy to one address
//   node broadcast.mjs --live [--hours 12]    the real send (run it under
//                                             systemd-run so it survives logout)
//
// SAFE TO RESTART. Every successful send is appended (as a hash, never the
// address) to /var/lib/dotdash-signup/broadcasts/<CAMPAIGN>.jsonl, and a re-run
// skips anyone already in it. Stop it, fix something, start it again.
//
// UNSUBSCRIBE uses the very same signed link as the welcome email, so the
// existing endpoint in signup.mjs handles it: same secret file, same format.
// The audience is re-read every so often during a run, so someone who
// unsubscribes partway through the day is not mailed later in the same run.
//
// ORDER. People who signed up on the website go first; the contacts imported
// in bulk (the giveaway opt-ins, the Instagram survey) go last, because they
// never used the form and are the likeliest to ignore or flag a message.
// Resend does not record a contact's source, so an import is recognised by
// what an import looks like: many contacts created in the same minute.
//
// WITHIN each group the order is SHUFFLED, not oldest-first (Sam, 2026-12-14).
// Sending by age meant the same people were last every single time, and on a
// first-come-first-served sale the send order IS the queue: whoever is mailed in
// the fourth hour is buying from whatever the first hour left behind.
//
// The shuffle is a sort on sha256(CAMPAIGN | email), which is better than
// shuffling the array for two reasons. A given campaign always produces the SAME
// order, so a run that is stopped and restarted carries on in the order it began.
// And a contact's position relative to the others does not move when the audience
// grows mid-campaign, which a Fisher-Yates over a longer array would. A new
// campaign name gives a completely different order.
//
//   --by-age   fall back to the old oldest-first ordering.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// ------------------------------------------------------------- the message
// One campaign at a time lives here. A new campaign = a new CAMPAIGN name (so its
// sent-log starts empty) and new copy. Earlier ones are in git history:
//   warmup-2026-11  "Another way to get a Dot Dash is coming"        sent 2026-11-10/11, 234/0
//   drop1-open      "Buy a Dot Dash pair: Registration is open"      sent 2026-11-18, 260/0
//   drop1-lastcall  "Dot Dash registration closes today at noon ET"  sent 2026-11-20, 259/1 (an @example.com)
//   store-open-2026-11 "A few Dot Dash pairs, now $80, first come..."  sent 2026-11-29, 266/1 (an @example.com)
//   store-sale-2026-12 "A Dot Dash pair is $80 until Friday at midnight" sent 2026-12-03, 267
// The header logo is site/media/email-mark.png, served from dotdashdevice.com: the
// 48-grid pixel mark at 3x, white ground (an email card is white in every client).
//
// drop-2026-12-15: five pairs opening at a stated minute, Sam's own copy.
// THE LIST IS NOT THE LIST THIS FILE USED TO MAIL. 575 of the 843 joined in the six days
// from 2026-12-08, after an Instagram reel went round, and have had nothing but the
// welcome mail -- so this one opens by greeting them and saying what the reel was,
// instead of the "you have had three of these already" shorthand of the last two.
// The Instagram URL is the CLEAN reel link: the one Sam pasted carried a ?dmpr= share
// token tied to his own account, which has no business in 843 inboxes.
// Shipping and VAT are a footnote rather than a paragraph (Sam, 2026-12-14). The numbers
// are the real ones: $8 US, $20-$30 outside it, and the EU/UK import VAT the checkout
// actually adds -- see src/lib/import-tax.ts in the drop repo.
const CAMPAIGN = 'drop-2026-12-15';
const SUBJECT = 'Five Dot Dash pairs go on sale tomorrow at noon ET';
// The inbox's grey line under the subject. Without one, clients show the first
// words of the body, which here would be "DOT DASH Hello and welcome".
const PREHEADER = '$100 a pair until they are gone.';
const POSTAL = 'Dot Dash \u00b7 467 Van Buren St, Brooklyn, NY 11221';
const STORE_URL = 'https://dotdashdevice.com/store';
const REEL_URL = 'https://www.instagram.com/reel/DgqrX8UyzA0/';

const TEXT = `Hello and welcome to all the new members of the Dot Dash mailing list! (This post went viral last week: ${REEL_URL})

Many of you have asked when you can get your hands on Dot Dash. Here's your answer:

Five pairs go on sale tomorrow, Tuesday December 15, at noon ET.

$100 a pair. On sale until they sell out. ${STORE_URL}

There is a countdown on that page now. The Buy button turns on at noon Tuesday.

Sam
Dot Dash

FYI, shipping inside the US is $8. Outside it, $20 to $30 depending on where you are. If you are in the UK or the EU, import VAT is added at checkout \u2014 usually $26 to $33 on a $100 pair, so there is nothing to pay on delivery.

--
You're getting this because you joined the Dot Dash list.
Unsubscribe: %UNSUB%
${POSTAL}
`;

// Same shell as the welcome email in signup.mjs, so the list sees one sender.
const P = 'margin:0 0 12px';
const HTML = `<!doctype html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f6f5f3;-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${PREHEADER}&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f6f5f3">
<tr><td align="center" style="padding:28px 12px">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="520" style="width:100%;max-width:520px;background:#ffffff;border:1px solid #d8d3cb;border-radius:18px">
<tr><td style="padding:26px 24px 22px;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;color:#1b1a18">
<a href="https://dotdashdevice.com" style="display:block;text-align:center;text-decoration:none;color:#1b1a18;margin:0 0 20px">
<img src="https://dotdashdevice.com/media/email-mark.png" width="96" height="64" alt="Dot Dash" style="display:block;margin:0 auto 10px;width:96px;height:64px;border:0;outline:none;image-rendering:pixelated">
<span style="display:block;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:20px;line-height:1.2;letter-spacing:.04em">DOT DASH</span>
</a>
<p style="${P}">Hello and welcome to all the new members of the Dot Dash mailing list! (<a href="${REEL_URL}" style="color:#2563eb">This post</a> went viral last week&hellip;)</p>
<p style="${P}">Many of you have asked when you can get your hands on Dot Dash. Here&rsquo;s your answer:</p>
<p style="${P}"><strong>Five pairs go on sale tomorrow, Tuesday December 15, at noon ET.</strong></p>
<p style="${P}">$100 a pair. On sale until they sell out.</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 18px"><tr><td style="border-radius:12px;background:#2563eb">
<a href="${STORE_URL}" style="display:inline-block;padding:13px 20px 12px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:15px;letter-spacing:.04em;color:#ffffff;text-decoration:none;text-transform:uppercase">Buy a pair</a>
</td></tr></table>
<p style="${P}">There is a countdown on that page now. The Buy button turns on at noon Tuesday.</p>
<p style="margin:0 0 18px">Sam<br>Dot Dash</p>
<p style="margin:0;padding-top:14px;border-top:1px solid #ece8e1;font-size:13px;line-height:1.5;color:#55514b">FYI, shipping inside the US is $8. Outside it, $20 to $30 depending on where you are. If you are in the UK or the EU, import VAT is added at checkout &mdash; usually $26 to $33 on a $100 pair, so there is nothing to pay on delivery.</p>
</td></tr>
<tr><td style="padding:0 24px 20px;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;font-size:13px;line-height:1.5;color:#55514b;border-top:1px solid #ece8e1">
<p style="margin:14px 0 0">You&rsquo;re getting this because you joined the Dot Dash list. <a href="%UNSUB%" style="color:#2563eb">Unsubscribe</a>.</p>
<p style="margin:6px 0 0">Dot Dash &middot; 467 Van Buren St, Brooklyn, NY 11221</p>
</td></tr></table>
</td></tr></table>
</body></html>`;

// ------------------------------------------------------------------ config
const ENV_FILE = process.env.SIGNUP_ENV || '/root/dotdash_bridge/signup.env';
const STORE_DIR = process.env.SIGNUP_DIR || '/var/lib/dotdash-signup';
const SENT_DIR = path.join(STORE_DIR, 'broadcasts');
const SENT_FILE = path.join(SENT_DIR, `${CAMPAIGN}.jsonl`);
const MAX_SEND_RETRIES = 3;
const REFRESH_EVERY = Number(process.env.BCAST_REFRESH || 20);       // re-read the audience after this many sends
const BATCH_MINUTE_MIN = 5;     // this many contacts created in one minute = an import

// systemd parses signup.env itself for the signup unit; a shell would choke on
// EMAIL_FROM's angle brackets. So read it here the same way, never via `. file`.
function loadEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}
const env = { ...loadEnv(ENV_FILE), ...process.env };
const API_KEY = env.RESEND_API_KEY;
const AUDIENCE = env.RESEND_AUDIENCE_ID;
const FROM = env.EMAIL_FROM || 'Dot Dash <hello@dotdashdevice.com>';
// The email asks people to save hello@ and reply; replies must go there too.
const REPLY_TO = env.BROADCAST_REPLY_TO || 'hello@dotdashdevice.com';
const SITE = env.SITE_URL || 'https://dotdashdevice.com';

// ------------------------------------------------- unsubscribe (as signup.mjs)
const SECRET = env.SIGNUP_SECRET || (() => {
  const f = path.join(STORE_DIR, 'secret');
  // Never CREATE the secret here: a new one would not match the signup
  // service's, and every link in this email would be refused.
  if (!fs.existsSync(f)) return null;
  return fs.readFileSync(f, 'utf8').trim();
})();
const norm = (e) => e.toLowerCase().trim();
const hash = (e) => crypto.createHash('sha256').update(norm(e)).digest('hex');
const sign = (e) => crypto.createHmac('sha256', SECRET).update(norm(e)).digest('base64url').slice(0, 27);
const unsubUrl = (e) =>
  `${SITE}/signup/api/unsubscribe?e=${Buffer.from(norm(e)).toString('base64url')}&s=${sign(e)}`;

// ----------------------------------------------------------------- helpers
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const log = (...a) => console.log(stamp(), ...a);
const mask = (e) => { const [u, d] = e.split('@'); return `${u.slice(0, 2)}…@${d}`; };

async function resend(method, url, body) {
  const r = await fetch(`https://api.resend.com${url}`, {
    method,
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'dotdash-broadcast/1.0',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { ok: r.ok, status: r.status, json, text, headers: r.headers };
}

// Every contact in the audience, following pagination if Resend offers it.
async function audience() {
  const all = []; let after = null;
  for (let page = 0; page < 100; page++) {
    const q = after ? `?limit=100&after=${encodeURIComponent(after)}` : '?limit=100';
    const r = await resend('GET', `/audiences/${AUDIENCE}/contacts${q}`);
    if (!r.ok) throw new Error(`list contacts ${r.status}: ${r.text.slice(0, 200)}`);
    const rows = r.json?.data || [];
    all.push(...rows);
    if (!r.json?.has_more || !rows.length) break;
    after = rows[rows.length - 1].id;
  }
  return all;
}

function readSent() {
  const s = new Set();
  if (!fs.existsSync(SENT_FILE)) return s;
  for (const l of fs.readFileSync(SENT_FILE, 'utf8').split('\n')) {
    if (!l) continue;
    try { s.add(JSON.parse(l).h); } catch { /* torn line */ }
  }
  return s;
}

// Website signups first (oldest first: they have waited longest), then imports.
// This campaign's place in the queue for one address. Stable for a given campaign
// and address, and independent of who else is on the list.
const rank = (e) => crypto.createHash('sha256').update(`${CAMPAIGN}|${norm(e)}`).digest('hex');

function order(contacts) {
  const perMinute = new Map();
  for (const c of contacts) {
    const m = String(c.created_at || '').slice(0, 16);
    perMinute.set(m, (perMinute.get(m) || 0) + 1);
  }
  const isImport = (c) => (perMinute.get(String(c.created_at || '').slice(0, 16)) || 0) >= BATCH_MINUTE_MIN;
  const byAge = (a, b) => String(a.created_at).localeCompare(String(b.created_at));
  const byLot = (a, b) => rank(a.email).localeCompare(rank(b.email));
  const sort = BY_AGE ? byAge : byLot;
  const direct = contacts.filter((c) => !isImport(c)).sort(sort);
  const imported = contacts.filter(isImport).sort(sort);
  return { direct, imported, all: [...direct, ...imported] };
}

async function sendOne(email) {
  const url = unsubUrl(email);
  const payload = {
    from: FROM, reply_to: REPLY_TO, to: email, subject: SUBJECT,
    text: TEXT.replace('%UNSUB%', url),
    html: HTML.replace('%UNSUB%', url.replace(/&/g, '&amp;')),
    headers: {
      'List-Unsubscribe': `<${url}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
  for (let attempt = 0; ; attempt++) {
    const r = await resend('POST', '/emails', payload);
    if (r.ok) return r.json?.id || '(no id)';
    // 429 and 5xx are worth another go; a 4xx (bad address) never is.
    const retry = r.status === 429 || r.status >= 500;
    if (!retry || attempt >= MAX_SEND_RETRIES) throw new Error(`${r.status}: ${r.text.slice(0, 200)}`);
    await sleep(5000 * 2 ** attempt);
  }
}

// --------------------------------------------------------------------- main
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const val = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const LIVE = flag('--live');
const TEST = val('--test', null);
const HOURS = Number(val('--hours', '12'));
const BY_AGE = flag('--by-age');

if (!API_KEY || !AUDIENCE) { console.error(`RESEND_API_KEY and RESEND_AUDIENCE_ID must be set (read from ${ENV_FILE})`); process.exit(2); }
if (!SECRET) { console.error(`No unsubscribe secret at ${STORE_DIR}/secret. Refusing: links would not work.`); process.exit(2); }
if (!(HOURS > 0 && HOURS <= 72)) { console.error('--hours must be between 0 and 72'); process.exit(2); }

if (TEST) {
  const id = await sendOne(TEST);
  log(`TEST sent to ${TEST}: ${id}`);
  log(`from: ${FROM} | reply-to: ${REPLY_TO} | subject: ${SUBJECT}`);
  process.exit(0);
}

let contacts = await audience();
const active = (list) => list.filter((c) => c.email && !c.unsubscribed);
const sent = readSent();
let { direct, imported, all } = order(active(contacts));
let todo = all.filter((c) => !sent.has(hash(c.email)));

const gapMs = todo.length ? (HOURS * 3600_000) / todo.length : 0;
log(`audience: ${contacts.length} contacts, ${contacts.length - active(contacts).length} unsubscribed`);
log(`order: ${direct.length} website signups first, then ${imported.length} imported` +
    `, ${BY_AGE ? 'oldest first' : `shuffled within each by ${CAMPAIGN}`}`);
log(`already sent in ${CAMPAIGN}: ${sent.size} | to send now: ${todo.length}`);
log(`pace: one every ~${(gapMs / 60000).toFixed(1)} min (±30%), over ~${HOURS} h`);
log(`from: ${FROM} | reply-to: ${REPLY_TO}`);

if (!LIVE) {
  log('DRY RUN: nothing sent. First five in order:');
  for (const c of todo.slice(0, 5)) log(`   ${mask(c.email)}  created ${String(c.created_at).slice(0, 16)}`);
  console.log('\n--- subject ---\n' + SUBJECT + '\n--- text part (first recipient) ---\n' +
    (todo[0] ? TEXT.replace('%UNSUB%', unsubUrl(todo[0].email)) : '(nobody left to send to)'));
  process.exit(0);
}

fs.mkdirSync(SENT_DIR, { recursive: true, mode: 0o700 });
let ok = 0, failed = 0, sinceRefresh = 0;
// The latest copy of the audience, checked before EVERY send, and re-read every
// REFRESH_EVERY sends -- so someone who unsubscribes during the day is skipped
// from the next refresh on, not only if they happen to be next in line.
let current = new Map(contacts.map((x) => [norm(x.email), x]));
for (let i = 0; i < todo.length; i++) {
  const c = todo[i];

  if (sinceRefresh >= REFRESH_EVERY) {
    sinceRefresh = 0;
    try {
      current = new Map((await audience()).map((x) => [norm(x.email), x]));
    } catch (e) { log(`audience refresh failed (${e.message}); carrying on with the last copy`); }
  }
  const fresh = current.get(norm(c.email));
  if (!fresh || fresh.unsubscribed) { log(`skip ${mask(c.email)}: unsubscribed or removed`); continue; }

  try {
    const id = await sendOne(c.email);
    fs.appendFileSync(SENT_FILE, JSON.stringify({ h: hash(c.email), t: Date.now(), id }) + '\n', { mode: 0o600 });
    ok++; sinceRefresh++;
    log(`${ok + failed}/${todo.length} OK   ${mask(c.email)}  ${id}`);
  } catch (e) {
    failed++;
    log(`${ok + failed}/${todo.length} FAIL ${mask(c.email)}  ${e.message}`);
  }

  if (i < todo.length - 1) await sleep(gapMs * (0.7 + Math.random() * 0.6));
}
log(`done: ${ok} sent, ${failed} failed. A re-run sends only to those not yet sent.`);
process.exit(failed ? 1 : 0);
