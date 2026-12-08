import { db } from './database';
import { supabase } from './supabase';
import { MODE_MAP } from './modes';
import { applyModeGlow } from './modeGlow';

// The running Track timer. localStorage is this device's copy; vision_settings.live_timer
// is the shared one, also written by `scripts/coach.mjs start|stop` (starting the timer by
// asking Claude) and by other devices. startLiveTimerSync() keeps the two in step.

export interface LiveTimer {
  start: number; // ms epoch
  mode: string;
}
// `synced` = the shared copy is known to have held this timer. Only then does an empty
// shared copy mean "stopped elsewhere" rather than "our start never reached the server".
type LocalTimer = LiveTimer & { synced?: boolean };

const TIMER_KEY = 'active_timer';
const ENDED_KEY = 'ended_timer'; // start of the last timer ended here
const STALE_MS = 14 * 60 * 60 * 1000; // same cutoff as scripts/coach.mjs
const POLL_MS = 15 * 1000;

/** Fired after the timer was started or stopped from outside this window. */
export const TIMER_EVENT = 'livetimer:changed';

export function readTimer(): LocalTimer | null {
  try {
    const t = JSON.parse(localStorage.getItem(TIMER_KEY) || 'null');
    return t && typeof t.start === 'number' ? t : null;
  } catch {
    return null;
  }
}

const writeTimer = (t: LocalTimer) => localStorage.setItem(TIMER_KEY, JSON.stringify(t));

const markSynced = (start: number) => {
  const t = readTimer();
  if (t?.start === start && !t.synced) writeTimer({ ...t, synced: true });
};

// Best-effort: silently ignored offline or before the migration.
const push = (t: LiveTimer | null) =>
  db.visionSettings
    .upsert({ live_timer: t })
    .then(() => {
      if (t) markSynced(t.start);
    })
    .catch(() => {});

export function beginTimer(t: LiveTimer) {
  writeTimer(t);
  push(t);
}

export function endTimer() {
  const t = readTimer();
  if (t) localStorage.setItem(ENDED_KEY, String(t.start));
  localStorage.removeItem(TIMER_KEY);
  push(null);
}

async function reconcile() {
  const before = readTimer();
  const remote = await db.visionSettings.getLiveTimer();
  const local = readTimer();
  // Started or stopped here while the request was in flight: its answer is out of date.
  if (before?.start !== local?.start || before?.synced !== local?.synced) return;

  const running =
    remote && typeof remote.start === 'number' && MODE_MAP[remote.mode] && Date.now() - remote.start < STALE_MS
      ? remote
      : null;

  if (running) {
    if (local?.start === running.start) return markSynced(running.start);
    // Never drop a timer the server hasn't seen.
    if (local && !local.synced) return;
    // We ended this one but the clear didn't get through: send it again.
    if (localStorage.getItem(ENDED_KEY) === String(running.start)) return void push(null);
    writeTimer({ start: running.start, mode: running.mode, synced: true });
    applyModeGlow(running.mode);
  } else {
    if (remote || !local) return;
    if (!local.synced) {
      if (Date.now() - local.start < STALE_MS) push({ start: local.start, mode: local.mode });
      return;
    }
    localStorage.removeItem(TIMER_KEY);
    applyModeGlow(null);
  }
  window.dispatchEvent(new Event(TIMER_EVENT));
}

export function startLiveTimerSync() {
  const sync = () => {
    reconcile().catch(() => {});
  };
  sync();
  const poll = setInterval(sync, POLL_MS);
  window.addEventListener('focus', sync);
  window.addEventListener('online', sync);
  document.addEventListener('visibilitychange', sync);
  const channel = supabase
    .channel('live-timer-sync')
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'vision_settings' }, sync)
    .subscribe();
  return () => {
    clearInterval(poll);
    window.removeEventListener('focus', sync);
    window.removeEventListener('online', sync);
    document.removeEventListener('visibilitychange', sync);
    supabase.removeChannel(channel);
  };
}
