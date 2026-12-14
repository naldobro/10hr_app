#!/usr/bin/env node
// Coach helper for the scheduled Claude check-ins.
//   node scripts/coach.mjs data          -> prints a JSON snapshot of the user's real data
//   node scripts/coach.mjs post <slot>   -> reads a message on stdin, saves it to
//                                           vision_settings.coach so the app's Coach card shows it
//   node scripts/coach.mjs nudges        -> reads a JSON array of today's spoken nudge lines on stdin
//   node scripts/coach.mjs speak         -> speaks stdin aloud + shows a notification
//   node scripts/coach.mjs nudge         -> run by launchd every 7.5 min. Regular reminder every 15 min,
//                                           plus a goal reminder every 30 min in the gaps. Only while
//                                           you're not working (timer off) and under 10h
//   node scripts/coach.mjs tasks [day]   -> shows a day's to-do list (day: today | tomorrow | YYYY-MM-DD)
//   node scripts/coach.mjs add <day>     -> reads a JSON array of tasks on stdin, appends them to that day
//   node scripts/coach.mjs check|uncheck|skip|unskip|remove <day> <exact task text>  (skip = not doing it today, not counted as missed)
//   node scripts/coach.mjs start [basket] -> starts the app's timer (work | content | outreach | learning | variable)
//   node scripts/coach.mjs stop          -> stops the timer and logs the session
//   node scripts/coach.mjs discard       -> stops the timer without logging anything
//   node scripts/coach.mjs log <kind> [n] [note] -> records progress toward the goals (progress_entries table, the Track scoreboard):
//                                           gig | networking | call | client | batch | trial | test. n can be negative to correct
//   node scripts/coach.mjs progress      -> this week's and month's counts against the targets
//   node scripts/coach.mjs targets       -> sets the scoreboard targets (JSON on stdin)
//   node scripts/coach.mjs journal       -> reads a note on stdin, appends it to scripts/coach-journal.md
//   node scripts/coach.mjs pause <mins>  -> silence the nudger for a while (prayer, family, meal)
// Reads VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY from the project's .env.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = Object.fromEntries(
  readFileSync(join(root, '.env'), 'utf8')
    .split('\n')
    .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^["']|["']$/g, '')]),
);
const URL_ = env.VITE_SUPABASE_URL;
const KEY = env.VITE_SUPABASE_ANON_KEY;
const USER = 'single-user';
const headers = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

async function rest(path, init = {}) {
  const res = await fetch(`${URL_}/rest/v1/${path}`, { ...init, headers: { ...headers, ...(init.headers || {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

const ds = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const hhmm = (h) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;
const r1 = (n) => Math.round(n * 10) / 10;

// One task item: [1] = the <li> tag's attributes, [2] = its inner HTML. A task is done
// (data-checked="true"), skipped for the day (data-skipped="true": not done, not missed) or open.
const TASK_RE = /<li([^>]*class="doc-task"[^>]*)>([\s\S]*?)<\/li>/g;
const isSkipped = (attrs) => /data-skipped="true"/.test(attrs) && !/data-checked="true"/.test(attrs);
// Parse the weekly planner page (HTML with <h3 data-day> headings and doc-task items).
const stripHtml = (h) => h.replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
function parsePlanner(html) {
  const days = [];
  const parts = html.split(/(?=<h3[^>]*data-day=)/);
  for (const part of parts) {
    const m = part.match(/<h3[^>]*data-day="([^"]+)"[^>]*>([\s\S]*?)<\/h3>/);
    if (!m) continue;
    const body = part.slice(m.index + m[0].length);
    const tasks = [...body.matchAll(TASK_RE)]
      .map((t) => ({ text: stripHtml(t[2]), done: /data-checked="true"/.test(t[1]), ...(isSkipped(t[1]) ? { skipped: true } : {}) }))
      .filter((t) => t.text);
    const notes = stripHtml(body.replace(/<ul class="doc-tasks">[\s\S]*?<\/ul>/g, ''));
    days.push({ date: m[1], day: stripHtml(m[2]), tasks, ...(notes ? { notes: notes.slice(0, 600) } : {}) });
  }
  return days;
}

// ---- planner read/write -------------------------------------------------------
// Mirrors src/lib/plannerWeeks.ts: one vision_docs page per Monday-Sunday week, with an
// <h3 data-day> heading per day, mapped by strategist.weeks[mondayISO].
const parseDay = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
const mondayOf = (d) => addDays(d, -((d.getDay() + 6) % 7));
const shortDay = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const escHtml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const normTask = (t) => t.replace(/\s+/g, ' ').trim().toLowerCase();

function resolveDay(arg = 'today') {
  if (arg === 'today') return ds(new Date());
  if (arg === 'tomorrow') return ds(addDays(new Date(), 1));
  if (/^\d{4}-\d{2}-\d{2}$/.test(arg) && ds(parseDay(arg)) === arg) return arg;
  throw new Error(`bad day "${arg}": use today, tomorrow or YYYY-MM-DD`);
}

async function weekPage(dayISO, strategist) {
  const id = strategist?.weeks?.[ds(mondayOf(parseDay(dayISO)))];
  if (!id) return null;
  return (await rest(`vision_docs?select=*&id=eq.${id}&deleted_at=is.null`))?.[0] || null;
}

// Same page the app would create when you first open that week.
async function createWeekPage(dayISO) {
  const start = mondayOf(parseDay(dayISO));
  const end = addDays(start, 6);
  const title = `${shortDay(start)} – ${start.getMonth() === end.getMonth() ? end.getDate() : shortDay(end)}`;
  const content = Array.from({ length: 7 }, (_, i) => {
    const d = addDays(start, i);
    return `<h3 data-day="${ds(d)}">${d.toLocaleDateString('en-US', { weekday: 'short' })} · ${shortDay(d)}</h3><p><br></p>`;
  }).join('');
  const month = ds(addDays(start, 3)).slice(0, 7);
  const last = (await rest(`vision_docs?select=sort_order&user_id=eq.${USER}&notebook=eq.Planner&month=eq.${month}&order=sort_order.desc&limit=1`))?.[0];
  const [page] = await rest('vision_docs', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ user_id: USER, month, title, summary: '', content, color: '#0ea5e9', sort_order: (last?.sort_order || 0) + 1 }),
  });
  // Re-read right before writing so we only add the week mapping to the latest blob.
  const st = (await rest(`vision_settings?select=strategist&user_id=eq.${USER}`))?.[0]?.strategist || {};
  await rest(`vision_settings?user_id=eq.${USER}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ strategist: { ...st, weeks: { ...(st.weeks || {}), [ds(start)]: page.id } }, updated_at: new Date().toISOString() }),
  });
  return page;
}

// Apply `edit(sectionHtml)` to one day's section and save. The page as it was goes into
// version history first, and the save only lands if nobody else changed the page meanwhile.
async function editDay(dayISO, edit, { create = false } = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const st = (await rest(`vision_settings?select=strategist&user_id=eq.${USER}`))?.[0]?.strategist;
    const page = (await weekPage(dayISO, st)) || (create ? await createWeekPage(dayISO) : null);
    if (!page) throw new Error(`no planner page for the week of ${dayISO}`);
    const parts = (page.content || '').split(/(?=<h3[^>]*data-day=)/);
    const i = parts.findIndex((x) => x.startsWith('<h3') && x.slice(0, x.indexOf('>')).includes(`data-day="${dayISO}"`));
    if (i < 0) throw new Error(`the planner page has no heading for ${dayISO}`);
    const cut = parts[i].indexOf('</h3>') + 5;
    const body = parts[i].slice(cut);
    const next = edit(body);
    if (next === body) return false;
    parts[i] = parts[i].slice(0, cut) + next;
    await rest('vision_doc_snapshots', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ user_id: USER, doc_id: page.id, title: page.title, summary: page.summary || '', content: page.content || '' }),
    });
    const saved = await rest(`vision_docs?id=eq.${page.id}&updated_at=eq.${encodeURIComponent(page.updated_at)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ content: parts.join(''), updated_at: new Date().toISOString() }),
    });
    if (saved?.length) return true;
  }
  throw new Error('the planner kept changing while saving, try again');
}



async function showTasks(dayISO) {
  const st = (await rest(`vision_settings?select=strategist&user_id=eq.${USER}`))?.[0]?.strategist;
  const page = await weekPage(dayISO, st);
  const day = page ? parsePlanner(page.content || '').find((d) => d.date === dayISO) : null;
  console.log(JSON.stringify({ date: dayISO, tasks: day?.tasks || [], ...(day?.notes ? { notes: day.notes } : {}) }, null, 2));
}

async function addTasks(dayISO) {
  if (dayISO < ds(new Date())) throw new Error(`${dayISO} is in the past`);
  const input = JSON.parse(await readStdin());
  if (!Array.isArray(input) || !input.every((t) => typeof t === 'string')) throw new Error('expected a JSON array of strings');
  await editDay(dayISO, (body) => {
    const have = new Set([...body.matchAll(TASK_RE)].map((t) => normTask(stripHtml(t[2]))));
    const lis = [];
    for (const t of input) {
      const text = t.replace(/\s+/g, ' ').trim();
      if (!text || have.has(normTask(text))) continue;
      have.add(normTask(text));
      lis.push(`<li class="doc-task" data-checked="false">${escHtml(text)}</li>`);
    }
    if (!lis.length) return body;
    // Grow a list that ends the day's section; otherwise start a new one at the end.
    const tail = body.match(/<\/ul>((?:\s|<p><br\s*\/?><\/p>)*)$/);
    if (tail && body.lastIndexOf('<ul') === body.lastIndexOf('<ul class="doc-tasks">')) return body.slice(0, tail.index) + lis.join('') + body.slice(tail.index);
    const kept = body.replace(/(?:\s|<p><br\s*\/?><\/p>)+$/, '');
    return `${kept}<ul class="doc-tasks">${lis.join('')}</ul><p><br></p>`;
  }, { create: true });
  await showTasks(dayISO);
}

async function changeTask(action, dayISO, text) {
  if (!text) throw new Error('give the exact task text');
  let hit = false;
  await editDay(dayISO, (body) => body.replace(TASK_RE, (li, attrs, inner) => {
    if (hit || normTask(stripHtml(inner)) !== normTask(text)) return li;
    hit = true;
    if (action === 'remove') return '';
    const base = attrs.replace(/\s*data-checked="[^"]*"/g, '').replace(/\s*data-skipped="[^"]*"/g, '');
    const state = action === 'check' ? ' data-checked="true"' : action === 'skip' ? ' data-checked="false" data-skipped="true"' : ' data-checked="false"';
    return `<li${base}${state}>${inner}</li>`;
  }).replace(/<ul class="doc-tasks">\s*<\/ul>/g, '<p><br></p>'));
  if (!hit) throw new Error(`no task "${text}" on ${dayISO}`);
  await showTasks(dayISO);
}

// ---- timer -------------------------------------------------------------------
// The app follows vision_settings.live_timer (src/lib/liveTimer.ts), so writing it here
// starts or stops the timer on screen.
const BASKETS = { work: 'Work', content: 'Content', outreach: 'Outreach', learning: 'Learning', variable: 'Variable Efforts' };
const STALE_TIMER_MS = 14 * 3600000;
const clockOf = (ms) => new Date(ms).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });

async function getTimer() {
  const t = (await rest(`vision_settings?select=live_timer&user_id=eq.${USER}`))?.[0]?.live_timer;
  return t && typeof t.start === 'number' ? t : null;
}

// Only writes if the timer is still the one we read, so it can't undo a click in the app.
async function setTimer(from, to) {
  const same = from ? `live_timer->>start=eq.${from.start}` : 'live_timer->>start=is.null';
  const rows = await rest(`vision_settings?user_id=eq.${USER}&${same}&select=user_id`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ live_timer: to, updated_at: new Date().toISOString() }),
  });
  if (!rows?.length) throw new Error('the timer was changed in the app at the same moment, check it and try again');
}

async function startTimer(mode = 'work') {
  if (!Object.hasOwn(BASKETS, mode)) throw new Error(`unknown basket "${mode}": use ${Object.keys(BASKETS).join(', ')}`);
  const t = await getTimer();
  if (t) throw new Error(`a ${BASKETS[t.mode] || t.mode} timer is already running since ${clockOf(t.start)}: stop or discard it first`);
  const start = Date.now();
  await setTimer(null, { start, mode });
  console.log(`${BASKETS[mode]} timer started at ${clockOf(start)}`);
}

async function stopTimer(log) {
  const t = await getTimer();
  if (!t) throw new Error('no timer is running');
  if (!log) {
    await setTimer(t, null);
    return console.log(`timer from ${clockOf(t.start)} discarded, nothing logged`);
  }
  const now = new Date();
  if (now - t.start >= STALE_TIMER_MS) throw new Error(`this timer has been on since ${clockOf(t.start)}, so it was probably forgotten: ask when they really stopped, then finish it in the app with the right times, or discard it`);
  // Whole minutes, rounded like the app's finish screen. Past midnight it becomes one block per day.
  const began = new Date(t.start);
  const mins = (d) => Math.round(d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60);
  const blocks = (ds(began) === ds(now)
    ? [{ date: ds(now), from: mins(began), to: mins(now) }]
    : [{ date: ds(began), from: mins(began), to: 1440 }, { date: ds(now), from: 0, to: mins(now) }]
  ).filter((b) => b.to > b.from);
  if (!blocks.length) {
    await setTimer(t, null);
    return console.log('timer stopped, under a minute so nothing was logged');
  }
  const label = BASKETS[t.mode] || 'Work';
  const color = BASKETS[t.mode] ? t.mode : 'work';
  const eps = 0.001; // times are stored as 4-byte floats
  for (const b of blocks) {
    const day = await rest(`work_sessions?select=start_time,end_time,label&user_id=eq.${USER}&date=eq.${b.date}`);
    const hit = day.find((x) => b.from / 60 < x.end_time - eps && b.to / 60 > x.start_time + eps);
    if (hit) throw new Error(`not logged, it overlaps "${hit.label}" (${hhmm(hit.start_time)}-${hhmm(hit.end_time)}) on ${b.date}. The timer is still running: finish it in the app, or discard it`);
  }
  await rest('work_sessions', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(blocks.map((b) => ({ user_id: USER, date: b.date, start_time: b.from / 60, end_time: b.to / 60, label, color }))),
  });
  let total = 0;
  for (const b of blocks) {
    const day = await rest(`work_sessions?select=start_time,end_time&user_id=eq.${USER}&date=eq.${b.date}`);
    total = day.reduce((n, x) => n + x.end_time - x.start_time, 0);
    await rest('daily_summaries?on_conflict=user_id,date', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ user_id: USER, date: b.date, total_hours: total, updated_at: now.toISOString() }),
    });
  }
  // Last, so the session is already there when the app sees the timer stop and reloads.
  await setTimer(t, null);
  console.log(`logged ${blocks.reduce((n, b) => n + b.to - b.from, 0)} min of ${label}, ${r1(total)}h on ${blocks.at(-1).date}`);
}

// ---- goal progress -----------------------------------------------------------
// The user tells Claude what they did ("sent 3 gigs", "had a networking call"); Claude logs it.
// Entries live in the progress_entries table (append-only), so the Track tab's scoreboard and its
// +1 buttons read and write the same numbers. Targets live in vision_settings.progress_targets.
const JOURNAL_FILE = join(root, 'scripts', 'coach-journal.md');
const KINDS = {
  gig: 'gigs sent (outreach)',
  networking: 'networking calls',
  call: 'other calls (interviews, client calls)',
  client: 'clients closed',
  batch: 'client work batches finished',
  trial: 'trial client started or closed',
  test: 'test projects delivered',
};

async function progress(now = new Date()) {
  const today = ds(now);
  const weekStart = ds(mondayOf(now));
  const monthStart = today.slice(0, 8) + '01';
  const since = [monthStart, weekStart, ds(addDays(now, -13))].sort()[0];
  const [entries, settings] = await Promise.all([
    rest(`progress_entries?select=date,kind,n,note,created_at&user_id=eq.${USER}&date=gte.${since}&order=created_at.asc`),
    rest(`vision_settings?select=progress_targets&user_id=eq.${USER}`),
  ]);
  const count = (from, to = today) => {
    const out = Object.fromEntries(Object.keys(KINDS).map((k) => [k, 0]));
    for (const e of entries) if (e.date >= from && e.date <= to && out[e.kind] !== undefined) out[e.kind] += Number(e.n) || 0;
    return out;
  };
  const targets = settings?.[0]?.progress_targets || {};
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  // Gigs are a daily number, so the week counts days that reached it.
  const perDay = targets.week?.gig_per_day || 6;
  const gigDays = Array.from({ length: 7 }, (_, i) => ds(addDays(mondayOf(now), i))).filter((d) => d <= today);
  return {
    kinds: KINDS,
    targets,
    today: count(today),
    this_week: count(weekStart),
    this_month: count(monthStart),
    gig_days_hit_this_week: gigDays.filter((d) => count(d, d).gig >= perDay).length,
    gig_days_so_far_this_week: gigDays.length,
    days_left_in_week_including_today: 7 - ((now.getDay() + 6) % 7),
    days_left_in_month_including_today: daysInMonth - now.getDate() + 1,
    recent_entries: entries.filter((e) => e.date >= ds(addDays(now, -13))).slice(-30),
  };
}

async function logProgress(kind, args) {
  if (!KINDS[kind]) throw new Error(`unknown kind "${kind}": use ${Object.keys(KINDS).join(', ')}`);
  let n = 1;
  if (args.length && /^-?\d+$/.test(args[0])) n = Number(args.shift());
  await rest('progress_entries', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ user_id: USER, date: ds(new Date()), kind, n, note: args.join(' ').trim() }),
  });
  const pr = await progress();
  console.log(`logged ${n} ${KINDS[kind]}. Today ${pr.today[kind]}, this week ${pr.this_week[kind]}, this month ${pr.this_month[kind]}`);
}

// Set the scoreboard targets: JSON on stdin, e.g. {"week":{"gig_per_day":6,"networking":8,"client":2},"month":{"networking":12}}
async function setTargets() {
  const t = JSON.parse(await readStdin());
  if (!t || typeof t !== 'object' || Array.isArray(t)) throw new Error('expected a JSON object');
  await rest(`vision_settings?user_id=eq.${USER}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ progress_targets: t, updated_at: new Date().toISOString() }),
  });
  console.log(JSON.stringify(t));
}

async function journal() {
  const note = (await readStdin()).replace(/\s+/g, ' ').trim();
  if (!note) throw new Error('empty note on stdin');
  const head = existsSync(JOURNAL_FILE) ? '' : '# Coach journal\n\n';
  const now = new Date();
  writeFileSync(JOURNAL_FILE, head + (existsSync(JOURNAL_FILE) ? readFileSync(JOURNAL_FILE, 'utf8') : '') + `- ${ds(now)} ${hhmm(now.getHours() + now.getMinutes() / 60)}: ${note}\n`);
  console.log('noted');
}
const readJournal = () => {
  try { return readFileSync(JOURNAL_FILE, 'utf8').split('\n').filter((l) => l.startsWith('- ')).slice(-25); } catch { return []; }
};

// Goal reminders built from the live counts, so each one says something true and current.
function goalReminders(d) {
  const p = d.progress;
  const t = p.targets.week || {};
  const m = p.targets.month || {};
  const wl = p.days_left_in_week_including_today;
  const ml = p.days_left_in_month_including_today;
  const days = (n) => (n === 1 ? 'today is the last day of the week' : `${n} days left this week`);
  const lines = [];
  const gigT = t.gig_per_day || 6;
  if (p.today.gig < gigT) lines.push(p.today.gig
    ? `Mate, ${p.today.gig} of ${gigT} gigs sent today. ${gigT - p.today.gig} more and outreach is done for the day.`
    : `Mate, no gigs logged today yet, and the number is ${gigT}. Pick the best listing and send that one first.`);
  if (t.networking && p.this_week.networking < t.networking) lines.push(`Mate, networking calls this week: ${p.this_week.networking} of ${t.networking}, and ${days(wl)}. Who can you message right now to book one?`);
  if (t.client && p.this_week.client < t.client) lines.push(`Mate, clients closed this week: ${p.this_week.client} of ${t.client}. Every gig and every follow up is a shot at one of them. ${wl === 1 ? 'Last day, make it count.' : `${wl} days to go.`}`);
  if (t.batch && p.this_week.batch < t.batch) lines.push(`Mate, client batches this week: ${p.this_week.batch} of ${t.batch}. Keeping the current client happy is part of ten k a month.`);
  if (t.trial && p.this_week.trial < t.trial) lines.push(`Mate, the trial client is still open this week. What's the one thing that moves it to a yes?`);
  if (m.networking && p.this_month.networking < m.networking) lines.push(`Mate, ${p.this_month.networking} of ${m.networking} networking calls this month, ${ml} days left. That's about ${Math.max(1, Math.ceil((m.networking - p.this_month.networking) / Math.max(1, Math.ceil(ml / 7))))} a week from here.`);
  lines.push(`Mate, the month's goal is a ten k a month base, and ${ml === 1 ? "it's the last day" : `${ml} days are left`}. Clients come from gigs sent and calls booked. Which one are you doing next?`);
  if (d.planner_today.tasks.some((x) => !x.done && !x.skipped)) lines.push('Mate, from today\'s list: {task}. Does it move one of the week\'s goals? Then that\'s the next block.');
  return lines;
}

// ---- the agreed daily plan (4 / 3 / 3, gym in the morning; set 2026-12-11) ----------
// Checkpoints: cumulative hours that should be done by a given time. Block 1 (4h by
// 1pm) is the "day won" line; 10h by 9pm is the target, not the pass mark.
const CHECKPOINTS = [
  { block: 1, from: 8.5, by: 13, start: 0, cumulative: 4 },
  { block: 2, from: 14, by: 17, start: 4, cumulative: 7 },
  { block: 3, from: 18, by: 21, start: 7, cumulative: 10 },
];
const DAY_PLAN = [
  { from: 6.5, to: 8, what: 'gym', quiet: true },
  { from: 8, to: 8.5, what: 'getting ready for block 1', quiet: true },
  { from: 8.5, to: 13, what: 'work (block 1): 4h by 1pm, one 30 min break inside' },
  { from: 13, to: 14, what: 'lunch break', quiet: true },
  { from: 14, to: 17, what: 'work (block 2): 3h, 7h total by 5pm' },
  { from: 17, to: 18, what: 'break', quiet: true },
  { from: 18, to: 21, what: 'work (block 3): 3h, 10h total by 9pm' },
  { from: 21, to: 23.5, what: 'buffer: catch up if behind, otherwise free' },
];
const fmtH = (h) => { const hh = Math.floor(h), mm = Math.round((h - hh) * 60); const ap = hh >= 12 ? 'pm' : 'am'; return `${((hh + 11) % 12) + 1}${mm ? ':' + String(mm).padStart(2, '0') : ''}${ap}`; };
// Hours that should be done by now if every block runs to plan (straight line inside a block).
function expectedBy(h) {
  let e = 0;
  for (const c of CHECKPOINTS) {
    if (h < c.from) return e;
    if (h < c.by) return c.start + (c.cumulative - c.start) * (h - c.from) / (c.by - c.from);
    e = c.cumulative;
  }
  return e;
}
function planStatus(hourNow, hoursDone) {
  const slot = DAY_PLAN.find((p) => hourNow >= p.from && hourNow < p.to) || null;
  const next = CHECKPOINTS.find((c) => hourNow < c.by) || null;
  const passed = CHECKPOINTS.filter((c) => hourNow >= c.by);
  const current = CHECKPOINTS.find((c) => hourNow >= c.from && hourNow < c.by) || null;
  const expected = r1(expectedBy(hourNow));
  return {
    plan: 'gym 6:30-8am, block 1 8:30am-1pm (4h, 30 min break inside), lunch 1-2, block 2 2-5pm (3h, 7h total), break 5-6, block 3 6-9pm (3h, 10h total), buffer till 11:30pm',
    day_plan: DAY_PLAN.map((p) => `${fmtH(p.from)}-${fmtH(p.to)} ${p.what}`),
    now_in_plan: slot ? slot.what : 'outside the plan (before 6:30am or after 11:30pm)',
    is_quiet_window: !!slot?.quiet,
    current_block: current ? current.block : null,
    pace: { expected_by_now: expected, done: hoursDone, ahead_by_hours: r1(hoursDone - expected) },
    next_checkpoint: next ? { block: next.block, by: fmtH(next.by), need_total: next.cumulative, still_needed: r1(Math.max(0, next.cumulative - hoursDone)), hours_until_checkpoint: r1(next.by - hourNow) } : null,
    checkpoints_passed: passed.map((c) => ({ block: c.block, by: fmtH(c.by), needed: c.cumulative, hit: hoursDone >= c.cumulative })),
    day_won_block1_done: hoursDone >= 4,
  };
}

// Spoken "which block, and am I behind" line, built from the live numbers.
const spokenHours = (x) => {
  const m = Math.round(x * 60);
  if (m < 60) return `${m} minutes`;
  const h = Math.floor(m / 60), r = m % 60;
  const hs = `${h} hour${h === 1 ? '' : 's'}`;
  return r ? `${hs} ${r}` : hs;
};
function blockLine(d) {
  const done = d.today_hours_including_running_timer;
  const gap = done - d.pace.expected_by_now;
  const nc = d.next_checkpoint;
  const pace = gap >= 0.25 ? `You're ${spokenHours(gap)} ahead, keep it going.`
    : gap > -0.25 ? 'Right on pace.'
    : `You're ${spokenHours(-gap)} behind pace.`;
  if (d.current_block && nc) {
    return `Mate, block ${d.current_block}, ${spokenHours(done)} done today, need ${nc.need_total} by ${speakableTimes(nc.by.replace(/(\d)(am|pm)$/, '$1 $2'))}. ${pace}`;
  }
  if (!nc) return done >= d.target_hours_per_day ? null
    : `Mate, blocks are over, ${spokenHours(done)} today, ${spokenHours(d.target_hours_per_day - done)} short of ten. The buffer runs till half eleven.`;
  return null;
}

async function data() {
  const now = new Date();
  const today = ds(now);
  const from = ds(addDays(now, -59));
  const [sessions, settingsArr] = await Promise.all([
    rest(`work_sessions?select=date,start_time,end_time,label,color&user_id=eq.${USER}&date=gte.${from}&order=date.asc,start_time.asc`),
    rest(`vision_settings?select=*&user_id=eq.${USER}`),
  ]);
  const s = settingsArr?.[0] || {};

  const byDay = {};
  for (const x of sessions) byDay[x.date] = (byDay[x.date] || 0) + (x.end_time - x.start_time);
  const hoursOn = (d) => r1(byDay[ds(d)] || 0);

  // Streaks count back from yesterday, plus today if today already qualifies.
  const streak = (min) => {
    let n = 0;
    let d = (byDay[today] || 0) >= min ? now : addDays(now, -1);
    while ((byDay[ds(d)] || 0) >= min && n < 60) { n++; d = addDays(d, -1); }
    return n;
  };
  // Time per basket (Track timer modes). Legacy color keys count as Work.
  const MODE_LABELS = { work: 'Work (client work + test projects)', content: 'Content', outreach: 'Outreach (applications + outreach)', learning: 'Learning', variable: 'Variable Efforts' };
  const byMode = (fromDate, toDate) => {
    const out = {};
    for (const x of sessions) {
      if (x.date < fromDate || x.date > toDate) continue;
      const k = MODE_LABELS[x.color] ? x.color : 'work';
      out[MODE_LABELS[k]] = r1((out[MODE_LABELS[k]] || 0) + (x.end_time - x.start_time));
    }
    return out;
  };
  const workedDates = Object.keys(byDay).filter((k) => byDay[k] > 0 && k < today).sort();
  const lastWorked = workedDates.at(-1) || null;
  const daysSinceLastWork = lastWorked ? Math.round((new Date(today) - new Date(lastWorked)) / 864e5) : null;

  const last14 = Array.from({ length: 14 }, (_, i) => { const d = addDays(now, i - 13); return { date: ds(d), dow: d.toLocaleDateString('en-US', { weekday: 'short' }), hours: hoursOn(d) }; });
  const sum = (arr) => r1(arr.reduce((a, b) => a + b.hours, 0));
  const monday = addDays(now, -((now.getDay() + 6) % 7));
  const thisWeek = last14.filter((d) => d.date >= ds(monday));

  const st = s.strategist || {};
  const stages = st.stages || [];
  const active = stages.find((x) => !x.done) || stages.at(-1) || null;
  const coach = Array.isArray(s.coach) ? s.coach : [];
  // Only yesterday, today and later count as live. Older unfinished tasks are left out on
  // purpose: they're history, and reading them out as current to-dos was misleading.
  const yesterday = ds(addDays(now, -1));
  const tomorrow = ds(addDays(now, 1));
  let planner = [];
  let plannerLoaded = true;
  try {
    const ids = [...new Set([yesterday, today, tomorrow].map((d) => st.weeks?.[ds(mondayOf(parseDay(d)))]).filter(Boolean))];
    if (ids.length) {
      const pages = await rest(`vision_docs?select=content&id=in.(${ids.join(',')})&deleted_at=is.null`);
      planner = pages.flatMap((p) => parsePlanner(p.content || ''));
    }
  } catch { plannerLoaded = false; }
  const plannerDay = (date) => planner.find((d) => d.date === date) || { date, tasks: [] };
  const timer = s.live_timer && typeof s.live_timer.start === 'number' ? s.live_timer : null;
  // A timer older than 14h is a stale leftover (app closed mid-session) — ignore it.
  const timerMins = timer ? Math.round((Date.now() - timer.start) / 60000) : 0;
  const timerRunning = !!timer && timerMins < 14 * 60;

  return {
    now: now.toString(),
    today,
    weekday: now.toLocaleDateString('en-US', { weekday: 'long' }),
    hour_now: r1(now.getHours() + now.getMinutes() / 60),
    target_hours_per_day: 10,
    ...planStatus(now.getHours() + now.getMinutes() / 60, r1(hoursOn(now) + (timerRunning ? timerMins / 60 : 0))),
    today_hours: hoursOn(now),
    timer_running: timerRunning,
    timer_running_minutes: timerRunning ? timerMins : 0,
    today_hours_including_running_timer: r1(hoursOn(now) + (timerRunning ? timerMins / 60 : 0)),
    today_sessions: sessions.filter((x) => x.date === today).map((x) => `${hhmm(x.start_time)}-${hhmm(x.end_time)} ${x.label}`),
    days_since_last_work_before_today: daysSinceLastWork,
    last_worked_date: lastWorked,
    streak_any_work_days: streak(0.01),
    streak_8h_days: streak(8),
    this_week_hours: sum(thisWeek),
    hours_by_basket_today: byMode(today, today),
    hours_by_basket_this_week: byMode(ds(monday), today),
    hours_by_basket_last_30_days: byMode(ds(addDays(now, -29)), today),
    last_7_days_hours: sum(last14.slice(7)),
    previous_7_days_hours: sum(last14.slice(0, 7)),
    days_worked_last_30: Object.keys(byDay).filter((k) => k >= ds(addDays(now, -29)) && byDay[k] > 0).length,
    best_day_last_60: Object.entries(byDay).sort((a, b) => b[1] - a[1]).map(([date, h]) => ({ date, hours: r1(h) }))[0] || null,
    last_14_days: last14,
    active_stage: active,
    planner_loaded: plannerLoaded,
    planner_today: plannerDay(today),
    planner_tomorrow: plannerDay(tomorrow),
    planner_yesterday_unfinished: plannerDay(yesterday).tasks.filter((t) => !t.done && !t.skipped).map((t) => t.text),
    planner_done_this_week: planner.filter((d) => d.date >= ds(monday)).flatMap((d) => d.tasks.filter((t) => t.done).map((t) => ({ day: d.day, text: t.text }))),
    goal_focus: readGoals().focus || null,
    progress: await progress(now),
    journal_recent: readJournal(),
    // tier: 'top' = the week's #1 priority, 'side' = optional side task, 'main' = a regular goal.
    weekly_goals: (st.goals?.weekly || []).map((g) => ({ text: g.text, done: !!g.done, tier: g.tier || 'main' })),
    monthly_goals: (st.goals?.monthly || []).map((g) => ({ text: g.text, done: !!g.done, tier: g.tier || 'main' })),
    strategist_notes: (st.notes || []).map((n) => n.text),
    focus_pillars: s.focus_pillars || [],
    daily_plan_note: s.track_focus_note || '',
    coach_column_exists: Object.prototype.hasOwnProperty.call(s, 'coach'),
    timer_sync_column_exists: Object.prototype.hasOwnProperty.call(s, 'live_timer'),
    todays_nudge_lines: s.coach_nudges?.date === today ? s.coach_nudges.lines || [] : [],
    recent_coach_messages: coach.slice(-6).map((m) => ({ at: m.at, slot: m.slot, text: m.text })),
  };
}

async function post(slot) {
  const text = await readStdin();
  if (!text) throw new Error('empty message on stdin');
  const arr = await rest(`vision_settings?select=coach&user_id=eq.${USER}`);
  const prev = Array.isArray(arr?.[0]?.coach) ? arr[0].coach : [];
  const next = [...prev, { id: randomUUID(), at: new Date().toISOString(), slot, text }].slice(-60);
  await rest(`vision_settings?on_conflict=user_id`, {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ user_id: USER, coach: next, updated_at: new Date().toISOString() }),
  });
  console.log(`saved (${next.length} messages)`);
}

async function readStdin() {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text.trim();
}

// ---- voice -------------------------------------------------------------------
const STATE_FILE = join(homedir(), '.10hr-coach.json');
const readState = () => { try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { return {}; } };
const writeState = (st) => writeFileSync(STATE_FILE, JSON.stringify(st));

function pickVoice() {
  if (process.env.COACH_VOICE) return process.env.COACH_VOICE;
  try {
    const list = execFileSync('/usr/bin/say', ['-v', '?'], { encoding: 'utf8' }).split('\n').filter((l) => /en_(US|GB|IN|AU)/.test(l));
    const best = list.find((l) => l.includes('(Premium)')) || list.find((l) => l.includes('(Enhanced)'));
    return best ? best.replace(/\s+en_.*$/, '').trim() : null;
  } catch { return null; }
}

// `say` reads "1:49" as a duration ("1 minute 49"). Rewrite clock times as speech:
// "1:49 PM" -> "1 49 PM", "4:30pm" -> "4 30 PM", "11:05" -> "11 oh 5", "6:00" -> "6 o'clock".
function speakableTimes(text) {
  return text.replace(/\b(\d{1,2}):(\d{2})(\s*([ap])\.?\s?m\.?)?(?![\w])/gi, (_, h, m, ap, letter) => {
    const mm = Number(m);
    const mins = mm === 0 ? (ap ? '' : " o'clock") : mm < 10 ? ` oh ${mm}` : ` ${mm}`;
    return `${Number(h)}${mins}${ap ? ` ${letter.toUpperCase()}M` : ''}`;
  });
}
const spokenClock = (d) => { const h = d.getHours(), m = d.getMinutes(); return speakableTimes(`${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`); };

function speak(text, patch = {}) {
  const clean = speakableTimes(text.replace(/[*#`_>|]/g, '').replace(/\s+/g, ' ').trim());
  const short = clean.length > 180 ? clean.slice(0, 177) + '…' : clean;
  try {
    execFileSync('/usr/bin/osascript', ['-e', `display notification ${JSON.stringify(short)} with title "10Hr Coach" sound name "Glass"`]);
  } catch { /* notification is best-effort */ }
  const voice = pickVoice();
  const args = [...(voice ? ['-v', voice] : []), '-r', process.env.COACH_RATE || '205', clean];
  try { execFileSync('/usr/bin/say', args); } catch { /* muted / no audio */ }
  writeState({ ...readState(), lastSpokeAt: Date.now(), ...patch });
}

// ---- the 15-minute nudger -----------------------------------------------------
// Used only if the morning check-in didn't write today's lines. Kept about goals and
// progress, not "press Start" alarms.
const FALLBACK_IDLE = [
  'Mate, {hours} hours in today. Give the most important thing this block.',
  'Mate, it is {time}. One focused block now changes how the whole day feels.',
  'Mate, the mood comes after you start, not before. One block on the most important task, then see how you feel.',
  'Mate, {hours} hours so far. Every hour logged today is a vote for the person you are building.',
];
const FALLBACK_RUNNING = [
  'Mate, {hours} hours on the board today. Stay with this block.',
];

// Goal reminders live in scripts/coach-goals.json (gitignored: personal, repo is public).
function readGoals() {
  try { return JSON.parse(readFileSync(join(root, 'scripts', 'coach-goals.json'), 'utf8')); } catch { return {}; }
}
// Built from the live planner at the moment of speaking, so they can't go stale.
const TASK_LINES = [
  'Mate, from today\'s list: {task}.',
  'Mate, {open} left on today\'s list. How about this one: {task}.',
  'Mate, it is {time}. One to move forward now: {task}.',
];
const NO_LIST_LINE = 'Mate, there is nothing on today\'s list yet. Tell Claude what matters today and it will write the list for you.';
const ALL_DONE_LINE = 'Mate, everything on today\'s list is done. Keep the momentum, or line up tomorrow\'s tasks.';
const PLAN_TOMORROW_LINE = 'Mate, tomorrow\'s list is still empty. Two minutes with Claude now and you wake up knowing the first task.';

async function nudge() {
  const now = new Date();
  const h = now.getHours() + now.getMinutes() / 60;
  const start = Number(process.env.COACH_START || 6.5);
  const end = Number(process.env.COACH_END || 23.5);
  if (h < start || h >= end) return console.log('outside hours');
  const st = readState();
  if (st.pausedUntil && Date.now() < st.pausedUntil) return console.log('paused');
  // Runs every 7.5 min. Regular reminders keep their 15-minute rhythm; goal reminders
  // go in the gaps between them, so they add to the regular ones and never replace them.
  const since = (t) => (t ? (Date.now() - t) / 60000 : Infinity);
  if (since(st.lastCheckinAt) < 10) return console.log('check-in spoke recently');
  const regularDue = since(st.lastRegularAt) >= 14;
  const goalDue = !regularDue && since(st.lastGoalAt) >= 28 && since(st.lastSpokeAt) >= 5;
  if (!regularDue && !goalDue) return console.log('not due');

  const d = await data();
  const hours = d.today_hours_including_running_timer;
  if (hours >= d.target_hours_per_day) return console.log('target hit');
  // Gym, meals, prayer and family time are protected: never talk over them.
  if (d.is_quiet_window) return console.log(`quiet: ${d.now_in_plan}`);
  const open = d.planner_today.tasks.filter((t) => !t.done && !t.skipped);
  // Move through the open tasks, so one that never gets ticked off doesn't block the rest.
  const taskTurn = st.idxKey === `${d.today}:idle` ? Math.floor((st.idx || 0) / 2) : 0;
  const task = (open[taskTurn % (open.length || 1)]?.text || '').replace(/[.!?\s]+$/, '');
  const fill = (line) => line
    .replaceAll('{task}', () => task)
    .replaceAll('{open}', open.length === 1 ? '1 task' : `${open.length} tasks`)
    .replaceAll('{hours}', String(hours))
    .replaceAll('{left}', String(r1(d.target_hours_per_day - hours)))
    .replaceAll('{time}', spokenClock(now))
    .replaceAll('{need}', String(d.next_checkpoint ? d.next_checkpoint.still_needed : r1(d.target_hours_per_day - hours)))
    .replaceAll('{checkpoint}', d.next_checkpoint ? speakableTimes(d.next_checkpoint.by.replace(/(\d)(am|pm)$/, '$1 $2')).replace(/ (am|pm)$/i, (x) => x.toUpperCase()) : 'tonight');

  if (goalDue) {
    if (d.timer_running) return console.log('working');
    // Carries on across days, so you hear every line before any repeats.
    // Live goal progress, rotating so the same goal never comes twice in a row.
    const usable = goalReminders(d).filter((l) => task || !l.includes('{task}'));
    const i = st.goalIdx || 0;
    speak(fill(usable[i % usable.length]), { lastGoalAt: Date.now(), goalIdx: i + 1 });
    return;
  }

  const key = `${d.today}:${d.timer_running ? 'run' : 'idle'}`;
  const idx = st.idxKey === key ? (st.idx || 0) : 0;
  let line;
  if (d.timer_running) {
    // While working: stay quiet, except a short progress line about once an hour.
    // That line says which block you're in and whether you're ahead or behind.
    if (now.getMinutes() >= 15) return console.log('working');
    line = blockLine(d) || FALLBACK_RUNNING[idx % FALLBACK_RUNNING.length];
  } else {
    const ai = d.todays_nudge_lines.filter((l) => typeof l === 'string' && l.trim());
    const pool = ai.length ? ai : FALLBACK_IDLE;
    // Rotation: block + pace, then the live to-do list, then a written line.
    const turn = Math.floor(idx / 3);
    line = pool[turn % pool.length];
    const bl = blockLine(d);
    if (idx % 3 === 0 && bl) line = bl;
    else if (idx % 3 === 1 && d.planner_loaded) {
      if (h >= 21 && !d.planner_tomorrow.tasks.length && turn % 2 === 0) line = PLAN_TOMORROW_LINE;
      else if (open.length) line = TASK_LINES[turn % TASK_LINES.length];
      else line = d.planner_today.tasks.length ? ALL_DONE_LINE : NO_LIST_LINE;
    }
  }
  speak(fill(line), { lastRegularAt: Date.now(), idxKey: key, idx: idx + 1 });
}

async function saveNudges() {
  const lines = JSON.parse(await readStdin());
  if (!Array.isArray(lines)) throw new Error('expected a JSON array of strings');
  const today = ds(new Date());
  await rest(`vision_settings?on_conflict=user_id`, {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ user_id: USER, coach_nudges: { date: today, lines: lines.map(String).slice(0, 40) }, updated_at: new Date().toISOString() }),
  });
  const st = readState(); st.idxKey = null; writeState(st);
  console.log(`saved ${lines.length} nudge lines`);
}

const [cmd, arg, ...more] = process.argv.slice(2);
try {
  if (cmd === 'data') console.log(JSON.stringify(await data(), null, 2));
  else if (cmd === 'post') await post(arg || 'note');
  else if (cmd === 'nudges') await saveNudges();
  else if (cmd === 'speak') speak(await readStdin(), { lastCheckinAt: Date.now() });
  else if (cmd === 'nudge') await nudge();
  else if (cmd === 'tasks') await showTasks(resolveDay(arg));
  else if (cmd === 'add') await addTasks(resolveDay(arg));
  else if (['check', 'uncheck', 'skip', 'unskip', 'remove'].includes(cmd)) await changeTask(cmd === 'unskip' ? 'uncheck' : cmd, resolveDay(arg), more.join(' '));
  else if (cmd === 'start') await startTimer(arg);
  else if (cmd === 'stop' || cmd === 'discard') await stopTimer(cmd === 'stop');
  else if (cmd === 'log') await logProgress(arg, more);
  else if (cmd === 'progress') console.log(JSON.stringify(await progress(), null, 2));
  else if (cmd === 'targets') await setTargets();
  else if (cmd === 'journal') await journal();
  else if (cmd === 'pause') { const st = readState(); st.pausedUntil = Date.now() + Number(arg || 60) * 60000; writeState(st); console.log(`paused ${arg || 60} min`); }
  else { console.error('usage: coach.mjs data | post <slot> | nudges | speak | nudge | tasks [day] | add <day> | check|uncheck|skip|unskip|remove <day> <task> | start [basket] | stop | discard | log <kind> [n] [note] | progress | targets (JSON on stdin) | journal | pause <mins>'); process.exit(2); }
} catch (e) {
  console.error(String(e?.message || e));
  process.exit(1);
}
