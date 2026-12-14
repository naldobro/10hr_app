import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Minus, Plus, Trophy } from 'lucide-react';
import { db } from '../lib/database';
import { supabase } from '../lib/supabase';
import { iso, addDays } from '../lib/visionUtils';
import { weekStartISO } from '../lib/plannerWeeks';
import type { ProgressEntry, ProgressTargets } from '../types';

// The weekly scoreboard on the Track tab: the numbers behind this week's goals
// (gigs sent, networking calls, clients closed) against their targets, with +1 / −1.
// Rows live in `progress_entries` and are shared with scripts/coach.mjs, so a gig the
// coach logs from chat shows here, and a tap here is what the coach reads next.
// Seeds from localStorage for an instant paint, then reconciles with Supabase.

const LS_ENTRIES = 'progress_entries_cache';
const LS_TARGETS = 'progress_targets_cache';
const DEFAULT_TARGETS: ProgressTargets = { week: { gig_per_day: 6, networking: 8, client: 2 }, month: { networking: 12 } };

type TileKey = 'gig' | 'networking' | 'client';

function readLS<T>(key: string, fallback: T): T {
  try {
    const v = JSON.parse(localStorage.getItem(key) || 'null');
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

const sum = (rows: ProgressEntry[], kind: string, from: string, to: string) =>
  rows.reduce((n, e) => (e.kind === kind && e.date >= from && e.date <= to ? n + (Number(e.n) || 0) : n), 0);

export default function Scoreboard() {
  const [entries, setEntries] = useState<ProgressEntry[]>(() => readLS(LS_ENTRIES, []));
  const [targets, setTargets] = useState<ProgressTargets>(() => readLS(LS_TARGETS, DEFAULT_TARGETS));
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const pending = useRef(0);

  const today = iso(now);
  const weekStart = weekStartISO(now);
  const weekEnd = iso(addDays(new Date(`${weekStart}T00:00:00`), 6));
  const monthStart = today.slice(0, 8) + '01';
  const since = monthStart < weekStart ? monthStart : weekStart;

  const load = useCallback(async () => {
    setNow(new Date());
    if (pending.current > 0) return; // don't stomp an optimistic tap mid-save
    try {
      const fresh = new Date();
      const ws = weekStartISO(fresh);
      const ms = iso(fresh).slice(0, 8) + '01';
      const [rows, t] = await Promise.all([db.progress.since(ms < ws ? ms : ws), db.progress.getTargets()]);
      if (pending.current > 0) return;
      setEntries(rows);
      localStorage.setItem(LS_ENTRIES, JSON.stringify(rows));
      const merged = { week: { ...DEFAULT_TARGETS.week, ...(t.week || {}) }, month: { ...DEFAULT_TARGETS.month, ...(t.month || {}) } };
      setTargets(merged);
      localStorage.setItem(LS_TARGETS, JSON.stringify(merged));
      setError(null);
    } catch {
      // Keep the cached numbers; the table may be missing if the migration wasn't run.
      setError('Scoreboard offline: check the connection, or run the progress_entries migration.');
    }
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, 60_000);
    const onVis = () => document.visibilityState === 'visible' && load();
    window.addEventListener('focus', load);
    document.addEventListener('visibilitychange', onVis);
    const channel = supabase
      .channel('progress-sync')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'progress_entries' }, () => load())
      .subscribe();
    return () => {
      clearInterval(id);
      window.removeEventListener('focus', load);
      document.removeEventListener('visibilitychange', onVis);
      supabase.removeChannel(channel);
    };
  }, [load]);

  const bump = async (kind: TileKey, n: 1 | -1) => {
    const temp: ProgressEntry = { id: `tmp-${Date.now()}`, date: today, kind, n, note: n < 0 ? 'correction (app)' : 'app', created_at: new Date().toISOString() };
    pending.current += 1;
    setEntries((prev) => [...prev, temp]);
    try {
      const saved = await db.progress.add({ date: temp.date, kind, n, note: temp.note });
      setEntries((prev) => {
        const next = prev.map((e) => (e.id === temp.id ? saved : e));
        localStorage.setItem(LS_ENTRIES, JSON.stringify(next));
        return next;
      });
      setError(null);
    } catch {
      setEntries((prev) => prev.filter((e) => e.id !== temp.id));
      setError("Couldn't save that tap. Check the connection, or run the progress_entries migration.");
    } finally {
      pending.current -= 1;
    }
  };

  const view = useMemo(() => {
    const visible = entries.filter((e) => e.date >= since);
    const perDay = targets.week?.gig_per_day ?? 6;
    const days: string[] = [];
    for (let i = 0; i < 7; i++) {
      const d = iso(addDays(new Date(`${weekStart}T00:00:00`), i));
      if (d <= today) days.push(d);
    }
    const daysHit = days.filter((d) => sum(visible, 'gig', d, d) >= perDay).length;
    const daysLeft = 7 - days.length + 1;
    return {
      gigToday: sum(visible, 'gig', today, today),
      gigWeek: sum(visible, 'gig', weekStart, today),
      perDay,
      daysHit,
      daysSoFar: days.length,
      daysLeft,
      netWeek: sum(visible, 'networking', weekStart, today),
      netMonth: sum(visible, 'networking', monthStart, today),
      netTarget: targets.week?.networking ?? 8,
      netMonthTarget: targets.month?.networking ?? 12,
      clientWeek: sum(visible, 'client', weekStart, today),
      clientTarget: targets.week?.client ?? 2,
    };
  }, [entries, targets, since, today, weekStart, monthStart]);

  const fmtDay = (s: string) => new Date(`${s}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

  return (
    <div className="paper-card paper-border paper-shadow rounded-2xl p-4 sm:p-5 flex flex-col">
      <div className="flex items-center gap-2 mb-3.5">
        <div className="w-7 h-7 rounded-full flex items-center justify-center bg-amber-500/15 dark:bg-white/10">
          <Trophy className="w-4 h-4 text-amber-600 dark:text-white" />
        </div>
        <span className="text-xs font-semibold uppercase tracking-wider ink-text-muted">Scoreboard · this week</span>
        <span className="ml-auto text-xs ink-text-muted tabular-nums">
          {fmtDay(weekStart)} – {fmtDay(weekEnd)} · {view.daysLeft === 1 ? 'last day' : `${view.daysLeft} days left`}
        </span>
      </div>

      <div className="flex flex-col gap-2 flex-1">
        <Tile
          label="Gigs today"
          color="#ff7a00"
          value={view.gigToday}
          target={view.perDay}
          sub={`Week ${view.gigWeek}/${view.perDay * 7} · ${view.daysHit}/${view.daysSoFar} days hit`}
          priority
          onPlus={() => bump('gig', 1)}
          onMinus={() => bump('gig', -1)}
          canMinus={view.gigToday > 0}
        />
        <Tile
          label="Networking"
          color="#00b4ff"
          value={view.netWeek}
          target={view.netTarget}
          sub={`Month ${view.netMonth}/${view.netMonthTarget}`}
          onPlus={() => bump('networking', 1)}
          onMinus={() => bump('networking', -1)}
          canMinus={view.netWeek > 0}
        />
        <Tile
          label="Clients closed"
          color="#00e676"
          value={view.clientWeek}
          target={view.clientTarget}
          sub="This week"
          onPlus={() => bump('client', 1)}
          onMinus={() => bump('client', -1)}
          canMinus={view.clientWeek > 0}
        />
      </div>

      {error && <p className="mt-2.5 text-xs text-red-500">{error}</p>}
    </div>
  );
}

function Tile({
  label,
  color,
  value,
  target,
  sub,
  priority,
  onPlus,
  onMinus,
  canMinus,
}: {
  label: string;
  color: string;
  value: number;
  target: number;
  sub: string;
  priority?: boolean;
  onPlus: () => void;
  onMinus: () => void;
  canMinus: boolean;
}) {
  const hit = target > 0 && value >= target;
  const pct = target > 0 ? Math.min(100, Math.round((value / target) * 100)) : 0;
  return (
    <div
      className="rounded-xl px-3 py-2.5 border transition-shadow"
      style={{
        borderColor: hit ? color : 'rgb(var(--glow-rgb, 255 255 255) / 0.12)',
        background: `linear-gradient(100deg, ${color}17, transparent 55%)`,
        boxShadow: hit ? `0 0 0 1px ${color}55, 0 0 18px ${color}40` : undefined,
      }}
    >
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider whitespace-nowrap" style={{ color }}>
              {label}
            </span>
            {priority && (
              <span className="text-[9px] font-black uppercase tracking-widest px-1.5 py-[1px] rounded" style={{ background: `${color}26`, color }}>
                #1
              </span>
            )}
            {hit && <Check className="w-3.5 h-3.5" style={{ color }} strokeWidth={3} />}
          </div>
          <span className="block text-[11px] ink-text-muted tabular-nums truncate">{sub}</span>
        </div>
        <div className="flex items-baseline gap-1 whitespace-nowrap">
          <span className="text-[26px] font-black tabular-nums leading-none ink-text">{value}</span>
          <span className="text-sm font-bold tabular-nums ink-text-muted">/ {target}</span>
        </div>
        <div className="flex items-center gap-1.5 flex-none">
          <button
            onClick={onMinus}
            disabled={!canMinus}
            title="Take one back (−1)"
            className="w-7 h-7 rounded-lg grid place-items-center ink-text-muted hover:ink-text disabled:opacity-25 disabled:cursor-not-allowed border border-black/10 dark:border-white/15 transition"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={onPlus}
            title="Log one (+1)"
            className="h-8 px-2.5 rounded-lg flex items-center gap-0.5 font-bold text-sm text-black active:scale-95 transition"
            style={{ background: color, boxShadow: `0 0 14px ${color}66` }}
          >
            <Plus className="w-4 h-4" strokeWidth={3} />1
          </button>
        </div>
      </div>
      <div className="mt-2 h-1 rounded-full overflow-hidden bg-black/10 dark:bg-white/10">
        <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${pct}%`, background: color }} />
      </div>
    </div>
  );
}
