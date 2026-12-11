// The agreed day plan (set 2026-12-11): gym in the morning, then 4 / 3 / 3 hour work
// blocks for a 10-hour day. scripts/coach.mjs keeps its own copy (CHECKPOINTS / DAY_PLAN)
// for the spoken reminders: change both together.

export type PlanSlot =
  | { kind: 'work'; block: number; from: number; to: number; target: number; label: string; note?: string }
  | { kind: 'rest'; from: number; to: number; label: string };

export const DAY_PLAN: PlanSlot[] = [
  { kind: 'rest', from: 6.5, to: 8, label: 'Gym' },
  { kind: 'work', block: 1, from: 8.5, to: 13, target: 4, label: 'Block 1', note: '30 min break inside' },
  { kind: 'rest', from: 13, to: 14, label: 'Lunch' },
  { kind: 'work', block: 2, from: 14, to: 17, target: 3, label: 'Block 2' },
  { kind: 'rest', from: 17, to: 18, label: 'Break' },
  { kind: 'work', block: 3, from: 18, to: 21, target: 3, label: 'Block 3' },
];

export const DAY_TARGET = 10;

export type WorkBlock = Extract<PlanSlot, { kind: 'work' }>;
export const WORK_BLOCKS = DAY_PLAN.filter((s): s is WorkBlock => s.kind === 'work');

export type Span = { from: number; to: number };

/** Hours of `spans` that fall inside [from, to). Overlapping spans are counted once. */
export function coveredHours(spans: Span[], from: number, to: number): number {
  return covered(spans, from, to).reduce((n, s) => n + (s.to - s.from), 0);
}

/** The parts of [from, to) that `spans` cover, merged and sorted. */
export function covered(spans: Span[], from: number, to: number): Span[] {
  const clipped = spans
    .map((s) => ({ from: Math.max(s.from, from), to: Math.min(s.to, to) }))
    .filter((s) => s.to > s.from)
    .sort((a, b) => a.from - b.from);
  const out: Span[] = [];
  for (const s of clipped) {
    const last = out[out.length - 1];
    if (last && s.from <= last.to) last.to = Math.max(last.to, s.to);
    else out.push({ ...s });
  }
  return out;
}

/** The parts of [from, to) that `spans` leave uncovered. */
export function gaps(spans: Span[], from: number, to: number): Span[] {
  const out: Span[] = [];
  let at = from;
  for (const s of covered(spans, from, to)) {
    if (s.from > at) out.push({ from: at, to: s.from });
    at = Math.max(at, s.to);
  }
  if (at < to) out.push({ from: at, to });
  return out;
}

/** Hours that should be done by `hour` if every block runs to plan (straight line inside a block). */
export function expectedBy(hour: number): number {
  let done = 0;
  for (const b of WORK_BLOCKS) {
    if (hour < b.from) return done;
    if (hour < b.to) return done + b.target * ((hour - b.from) / (b.to - b.from));
    done += b.target;
  }
  return done;
}

/** "1h 42m", "35m", "3h". */
export function fmtDuration(h: number): string {
  const m = Math.round(Math.max(0, h) * 60);
  if (m < 60) return `${m}m`;
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  return mm ? `${hh}h ${mm}m` : `${hh}h`;
}

/** 8.5 → "8:30", 13 → "1:00", with am/pm when asked. */
export function fmtClock(h: number, withMeridiem = false): string {
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60);
  const base = `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, '0')}`;
  return withMeridiem ? `${base}${hh >= 12 && hh < 24 ? 'pm' : 'am'}` : base;
}
