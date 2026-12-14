import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ListChecks, Plus, SkipForward } from 'lucide-react';
import { db } from '../lib/database';
import { supabase } from '../lib/supabase';
import { iso } from '../lib/visionUtils';
import { weekStartISO } from '../lib/plannerWeeks';
import { addDayTask, hasDay, readDayTasks, setTaskState, type DayTask, type TaskState } from '../lib/dayTasks';
import type { VisionDoc } from '../types';

// Today's to-do list on the Track tab, next to the timer. It's a live view of today's
// section of this week's planner page (Creative Strategist → Planner), so ticking here
// ticks there, and tasks the coach writes show up here. Three states: open, done,
// skipped. Seeds from localStorage for an instant paint, then reconciles.

const LS_KEY = 'today_tasks_cache';

function readCache(day: string): DayTask[] {
  try {
    const v = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
    return v?.date === day && Array.isArray(v.tasks) ? v.tasks : [];
  } catch {
    return [];
  }
}

export default function TodayTasks() {
  const [day, setDay] = useState(() => iso(new Date()));
  const [tasks, setTasks] = useState<DayTask[]>(() => readCache(iso(new Date())));
  const [docId, setDocId] = useState<string | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'nopage' | 'error'>('loading');
  const [draft, setDraft] = useState('');
  const docRef = useRef<VisionDoc | null>(null);
  const saving = useRef(0);

  const apply = useCallback((doc: VisionDoc | null, d: string) => {
    docRef.current = doc;
    if (!doc || doc.deleted_at || !hasDay(doc.content || '', d)) {
      setStatus('nopage');
      setTasks([]);
      return;
    }
    const list = readDayTasks(doc.content || '', d);
    setTasks(list);
    setStatus('ready');
    localStorage.setItem(LS_KEY, JSON.stringify({ date: d, tasks: list }));
  }, []);

  const load = useCallback(async () => {
    if (saving.current > 0) return;
    const d = iso(new Date());
    setDay(d);
    try {
      const s = await db.visionSettings.get();
      const id = s?.strategist?.weeks?.[weekStartISO(new Date())] || null;
      setDocId(id);
      const doc = id ? await db.visionDocs.getById(id) : null;
      if (saving.current > 0) return;
      apply(doc, d);
    } catch {
      setStatus((st) => (st === 'ready' ? st : 'error'));
    }
  }, [apply]);

  useEffect(() => {
    load();
    const id = setInterval(load, 30_000);
    const onVis = () => document.visibilityState === 'visible' && load();
    window.addEventListener('focus', load);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(id);
      window.removeEventListener('focus', load);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [load]);

  // Live: the coach or another device edited this week's page.
  useEffect(() => {
    if (!docId) return;
    const channel = supabase
      .channel(`today-tasks-${docId}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'vision_docs', filter: `id=eq.${docId}` }, () => load())
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [docId, load]);

  // Change the page with `edit`, saving only over the version we edited (retry on conflict).
  const mutate = async (edit: (html: string) => string | null, optimistic: DayTask[]) => {
    const before = tasks;
    setTasks(optimistic);
    saving.current += 1;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const doc = attempt === 0 && docRef.current ? docRef.current : docId ? await db.visionDocs.getById(docId) : null;
        if (!doc) throw new Error('no page');
        const next = edit(doc.content || '');
        if (next == null) throw new Error('changed');
        const saved = await db.visionDocs.updateIfUnchanged(doc.id, doc.updated_at, { content: next });
        if (saved) {
          apply(saved, day);
          return;
        }
        docRef.current = null; // stale: refetch on the next attempt
      }
      throw new Error('conflict');
    } catch {
      setTasks(before);
    } finally {
      saving.current -= 1;
    }
    load();
  };

  const setState = (t: DayTask, state: TaskState) =>
    mutate(
      (html) => setTaskState(html, day, t.index, t.text, state),
      tasks.map((x) => (x.index === t.index ? { ...x, state } : x))
    );

  const add = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    mutate((html) => addDayTask(html, day, text), [...tasks, { index: tasks.length, text, state: 'open' }]);
  };

  const done = tasks.filter((t) => t.state === 'done').length;
  const skipped = tasks.filter((t) => t.state === 'skipped').length;
  const counted = tasks.length - skipped;

  return (
    <div className="paper-card paper-border paper-shadow rounded-2xl p-4 sm:p-5 flex flex-col min-h-0">
      <div className="flex items-center gap-2 mb-3">
        <div className="w-7 h-7 rounded-full flex items-center justify-center bg-amber-500/15 dark:bg-white/10">
          <ListChecks className="w-4 h-4 text-amber-600 dark:text-white" />
        </div>
        <span className="text-xs font-semibold uppercase tracking-wider ink-text-muted">Today's list</span>
        {tasks.length > 0 && (
          <span className="ml-auto text-xs ink-text-muted tabular-nums">
            {done}/{counted} done{skipped ? ` · ${skipped} skipped` : ''}
          </span>
        )}
      </div>

      {tasks.length > 0 && (
        <div className="h-1 rounded-full overflow-hidden bg-black/10 dark:bg-white/10 mb-3">
          <div
            className="h-full rounded-full transition-[width] duration-500"
            style={{ width: `${counted ? (done / counted) * 100 : 0}%`, background: 'rgb(var(--glow-rgb, 255 255 255))' }}
          />
        </div>
      )}

      <div className="space-y-0.5 flex-1">
        {tasks.map((t) => (
          <div key={`${t.index}-${t.text}`} className="group flex items-center gap-2.5 rounded-lg px-1.5 py-1.5 hover:bg-black/[0.03] dark:hover:bg-white/[0.04]">
            <button
              onClick={() => setState(t, t.state === 'open' ? 'done' : 'open')}
              title={t.state === 'done' ? 'Mark not done' : t.state === 'skipped' ? 'Un-skip' : 'Mark done'}
              className="w-[19px] h-[19px] rounded-md flex-none grid place-items-center transition"
              style={{
                background: t.state === 'done' ? '#059669' : 'transparent',
                border: `1.5px ${t.state === 'skipped' ? 'dashed' : 'solid'} ${t.state === 'done' ? '#059669' : 'rgba(168,162,158,0.7)'}`,
              }}
            >
              {t.state === 'done' && <Check className="w-3 h-3 text-white" strokeWidth={3.5} />}
              {t.state === 'skipped' && <span className="block w-2 h-[1.5px] bg-stone-400" />}
            </button>
            <span
              className={`flex-1 min-w-0 text-[14px] leading-snug ${
                t.state === 'done' ? 'line-through ink-text-muted' : t.state === 'skipped' ? 'ink-text-muted italic opacity-70' : 'ink-text'
              }`}
            >
              {t.text}
            </span>
            {t.state === 'skipped' ? (
              <span className="text-[10px] font-bold uppercase tracking-wider ink-text-muted px-1.5 py-0.5 rounded border border-black/10 dark:border-white/15">
                Skipped
              </span>
            ) : (
              t.state === 'open' && (
                <button
                  onClick={() => setState(t, 'skipped')}
                  title="Skip today (not counted as missed)"
                  className="sm:opacity-0 group-hover:opacity-100 p-1 rounded ink-text-muted hover:ink-text transition flex-none"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                </button>
              )
            )}
          </div>
        ))}

        {tasks.length === 0 && (
          <p className="text-[13px] ink-text-muted py-2">
            {status === 'loading'
              ? 'Loading today…'
              : status === 'error'
                ? "Couldn't load today's list. Check the connection."
                : status === 'nopage'
                  ? 'No planner page for this week yet. Open Creative Strategist → Planner, or ask the coach.'
                  : 'Nothing planned for today yet. Add the first task.'}
          </p>
        )}
      </div>

      {status === 'ready' && (
        <div className="mt-2 flex items-center gap-2 px-1.5">
          <Plus className="w-4 h-4 ink-text-muted flex-none" />
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && add()}
            placeholder="Add a task for today…"
            className="flex-1 min-w-0 bg-transparent outline-none text-[14px] ink-text placeholder:ink-text-muted/60"
          />
        </div>
      )}
    </div>
  );
}
