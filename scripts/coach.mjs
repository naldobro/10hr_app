#!/usr/bin/env node
// Coach helper for the scheduled Claude check-ins.
//   node scripts/coach.mjs data          -> prints a JSON snapshot of the user's real data
//   node scripts/coach.mjs post <slot>   -> reads a message on stdin, saves it to
//                                           vision_settings.coach so the app's Coach card shows it
//   node scripts/coach.mjs nudges        -> reads a JSON array of today's spoken nudge lines on stdin
//   node scripts/coach.mjs speak         -> speaks stdin aloud + shows a notification
//   node scripts/coach.mjs nudge         -> run by launchd every 15 min: speaks a nudge only if
//                                           you're not working (timer off) and under 10h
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

// Parse the weekly planner page (HTML with <h3 data-day> headings and doc-task items).
const stripHtml = (h) => h.replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
function parsePlanner(html) {
  const days = [];
  const parts = html.split(/(?=<h3[^>]*data-day=)/);
  for (const part of parts) {
    const m = part.match(/<h3[^>]*data-day="([^"]+)"[^>]*>([\s\S]*?)<\/h3>/);
    if (!m) continue;
    const body = part.slice(m.index + m[0].length);
    const tasks = [...body.matchAll(/<li[^>]*class="doc-task"[^>]*data-checked="(true|false)"[^>]*>([\s\S]*?)<\/li>/g)]
      .map((t) => ({ text: stripHtml(t[2]), done: t[1] === 'true' }))
      .filter((t) => t.text);
    const notes = stripHtml(body.replace(/<ul class="doc-tasks">[\s\S]*?<\/ul>/g, ''));
    days.push({ date: m[1], day: stripHtml(m[2]), tasks, ...(notes ? { notes: notes.slice(0, 600) } : {}) });
  }
  return days;
}

// ---- the agreed daily plan (3.5 / 3.5 / 3, gym at 11) ------------------------
// Checkpoints: cumulative hours that should be done by a given time. Block 1 by
// 11:00 is the "day won" line; 10h is the target, not the pass mark.
const CHECKPOINTS = [
  { block: 1, by: 11, byLabel: 'eleven', cumulative: 3.5 },
  { block: 2, by: 16.5, byLabel: 'four thirty', cumulative: 7 },
  { block: 3, by: 22, byLabel: 'ten', cumulative: 10 },
];
const DAY_PLAN = [
  { from: 6.5, to: 8.25, what: 'work (block 1)' },
  { from: 8.25, to: 8.75, what: 'breakfast', quiet: true },
  { from: 8.75, to: 10.5, what: 'work (block 1) — 3.5h done by 10:30, buffer to 11' },
  { from: 10.5, to: 11, what: 'block 1 buffer' },
  { from: 11, to: 12, what: 'gym', quiet: true },
  { from: 12, to: 13, what: 'lunch break', quiet: true },
  { from: 13, to: 16.5, what: 'work (block 2), short break inside — 7h done by 4:30' },
  { from: 16.5, to: 18, what: 'rest break', quiet: true },
  { from: 18, to: 19.5, what: 'work (block 3)' },
  { from: 19.5, to: 20.5, what: 'dinner break', quiet: true },
  { from: 20.5, to: 22, what: 'work (block 3) — 10h done by 10pm' },
  { from: 22, to: 23.5, what: 'buffer: catch up if behind, otherwise free' },
];
const fmtH = (h) => { const hh = Math.floor(h), mm = Math.round((h - hh) * 60); const ap = hh >= 12 ? 'pm' : 'am'; return `${((hh + 11) % 12) + 1}${mm ? ':' + String(mm).padStart(2, '0') : ''}${ap}`; };
function planStatus(hourNow, hoursDone) {
  const slot = DAY_PLAN.find((p) => hourNow >= p.from && hourNow < p.to) || null;
  const next = CHECKPOINTS.find((c) => hourNow < c.by) || null;
  const passed = CHECKPOINTS.filter((c) => hourNow >= c.by);
  return {
    plan: '3.5h before 11am, gym 11-12, 3.5h more by 4:30pm (7h), 3h more by 10pm (10h), buffer till 11:30pm',
    day_plan: DAY_PLAN.map((p) => `${fmtH(p.from)}-${fmtH(p.to)} ${p.what}`),
    now_in_plan: slot ? slot.what : 'outside the plan (before 6:30am or after 11:30pm)',
    is_quiet_window: !!slot?.quiet,
    next_checkpoint: next ? { block: next.block, by: fmtH(next.by), need_total: next.cumulative, still_needed: r1(Math.max(0, next.cumulative - hoursDone)), hours_until_checkpoint: r1(next.by - hourNow) } : null,
    checkpoints_passed: passed.map((c) => ({ block: c.block, by: fmtH(c.by), needed: c.cumulative, hit: hoursDone >= c.cumulative })),
    day_won_block1_done: hoursDone >= 3.5,
  };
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
  const weekDocId = st.weeks?.[ds(monday)];
  let planner = [];
  if (weekDocId) {
    try {
      const doc = (await rest(`vision_docs?select=content&id=eq.${weekDocId}`))?.[0];
      if (doc?.content) planner = parsePlanner(doc.content);
    } catch { /* planner is optional */ }
  }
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
    planner_today: planner.find((d) => d.date === today) || null,
    planner_unfinished_earlier_this_week: planner.filter((d) => d.date < today).flatMap((d) => d.tasks.filter((t) => !t.done).map((t) => ({ day: d.day, text: t.text }))),
    planner_done_this_week: planner.flatMap((d) => d.tasks.filter((t) => t.done).map((t) => ({ day: d.day, text: t.text }))),
    planner_upcoming_this_week: planner.filter((d) => d.date > today && (d.tasks.length || d.notes)),
    weekly_goals: (st.goals?.weekly || []).map((g) => ({ text: g.text, done: !!g.done })),
    monthly_goals: (st.goals?.monthly || []).map((g) => ({ text: g.text, done: !!g.done })),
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

function speak(text) {
  const clean = speakableTimes(text.replace(/[*#`_>|]/g, '').replace(/\s+/g, ' ').trim());
  const short = clean.length > 180 ? clean.slice(0, 177) + '…' : clean;
  try {
    execFileSync('/usr/bin/osascript', ['-e', `display notification ${JSON.stringify(short)} with title "10Hr Coach" sound name "Glass"`]);
  } catch { /* notification is best-effort */ }
  const voice = pickVoice();
  const args = [...(voice ? ['-v', voice] : []), '-r', process.env.COACH_RATE || '205', clean];
  try { execFileSync('/usr/bin/say', args); } catch { /* muted / no audio */ }
  const st = readState(); st.lastSpokeAt = Date.now(); writeState(st);
}

// ---- the 15-minute nudger -----------------------------------------------------
// Used only if the morning check-in didn't write today's lines. Kept about goals and
// progress, not "press Start" alarms.
const FALLBACK_IDLE = [
  'Mate, {hours} hours in today. What is the next task on your list? Give it this block.',
  'Mate, it is {time}. The plan for today is in your planner. Pick the first unchecked task and give it one focused block.',
  'Mate, the mood comes after you start, not before. One block on the most important task, then see how you feel.',
  'Mate, {hours} hours so far. Every hour logged today is a vote for the person you are building.',
];
const FALLBACK_RUNNING = [
  'Mate, {hours} hours on the board today. Stay with this block.',
];

async function nudge() {
  const now = new Date();
  const h = now.getHours() + now.getMinutes() / 60;
  const start = Number(process.env.COACH_START || 6.5);
  const end = Number(process.env.COACH_END || 23.5);
  if (h < start || h >= end) return console.log('outside hours');
  const st = readState();
  if (st.pausedUntil && Date.now() < st.pausedUntil) return console.log('paused');
  // Don't talk right after a Claude check-in or another nudge.
  if (st.lastSpokeAt && Date.now() - st.lastSpokeAt < 10 * 60000) return console.log('spoke recently');

  const d = await data();
  const hours = d.today_hours_including_running_timer;
  if (hours >= d.target_hours_per_day) return console.log('target hit');
  // Gym, meals, prayer and family time are protected: never talk over them.
  if (d.is_quiet_window) return console.log(`quiet: ${d.now_in_plan}`);
  const fill = (line) => line
    .replaceAll('{hours}', String(hours))
    .replaceAll('{left}', String(r1(d.target_hours_per_day - hours)))
    .replaceAll('{time}', spokenClock(now))
    .replaceAll('{need}', String(d.next_checkpoint ? d.next_checkpoint.still_needed : r1(d.target_hours_per_day - hours)))
    .replaceAll('{checkpoint}', d.next_checkpoint ? speakableTimes(d.next_checkpoint.by.replace(/(\d)(am|pm)$/, '$1 $2')).replace(/ (am|pm)$/i, (x) => x.toUpperCase()) : 'tonight');

  let pool;
  if (d.timer_running) {
    // While working: stay quiet, except a short progress line about once an hour.
    if (now.getMinutes() >= 15) return console.log('working');
    pool = FALLBACK_RUNNING;
  } else {
    const ai = d.todays_nudge_lines.filter((l) => typeof l === 'string' && l.trim());
    pool = ai.length ? ai : FALLBACK_IDLE;
  }
  const key = `${d.today}:${d.timer_running ? 'run' : 'idle'}`;
  const idx = st.idxKey === key ? (st.idx || 0) : 0;
  speak(fill(pool[idx % pool.length]));
  const st2 = readState(); st2.idxKey = key; st2.idx = idx + 1; writeState(st2);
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

const [cmd, arg] = process.argv.slice(2);
try {
  if (cmd === 'data') console.log(JSON.stringify(await data(), null, 2));
  else if (cmd === 'post') await post(arg || 'note');
  else if (cmd === 'nudges') await saveNudges();
  else if (cmd === 'speak') speak(await readStdin());
  else if (cmd === 'nudge') await nudge();
  else if (cmd === 'pause') { const st = readState(); st.pausedUntil = Date.now() + Number(arg || 60) * 60000; writeState(st); console.log(`paused ${arg || 60} min`); }
  else { console.error('usage: coach.mjs data | post <slot> | nudges | speak | nudge | pause <mins>'); process.exit(2); }
} catch (e) {
  console.error(String(e?.message || e));
  process.exit(1);
}
