import { useEffect, useRef, useState, useCallback } from 'react';
import { db } from '../lib/database';
import { undoManager } from '../lib/undoManager';
import { WorkSession, DayData, HabitEntry } from '../types';
import MonthOverview from './MonthOverview';
import HabitMonthView from './HabitMonthView';
import HabitScheduleModal from './HabitScheduleModal';
import MotivationalQuote from './MotivationalQuote';
import DaySummary from './DaySummary';
import TimelineGraph from './TimelineGraph';
import TodayFocus from './TodayFocus';
import CoachCard from './CoachCard';
import Scoreboard from './Scoreboard';
import TodayTasks from './TodayTasks';
import ControlsPanel from './ControlsPanel';
import { TIMER_EVENT } from '../lib/liveTimer';
import MilestoneQuote from './MilestoneQuote';
import TodayHabits from './TodayHabits';
import {
  HabitField,
  todayStr,
  toDateStr,
  computeStreak,
  allPrayersDone,
  emptyHabitEntry,
} from '../lib/habits';
import { Undo2, Redo2, ChevronRight, ChevronLeft, Settings, X } from 'lucide-react';

interface TrackTabProps {
  currentMonth: Date;
}

export default function TrackTab({ currentMonth }: TrackTabProps) {
  const [monthData, setMonthData] = useState<DayData[]>([]);
  const [sessions, setSessions] = useState<WorkSession[]>([]);
  const [selectedDay, setSelectedDay] = useState<number>(new Date().getDate());
  const [workedHours, setWorkedHours] = useState(0);
  const [milestoneQuote, setMilestoneQuote] = useState<string>('');
  const [showQuote, setShowQuote] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [feedbackVisible, setFeedbackVisible] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [habitMap, setHabitMap] = useState<Map<string, HabitEntry>>(new Map());
  const [currentHabit, setCurrentHabit] = useState<HabitEntry | null>(null);
  const [habitViewOpen, setHabitViewOpen] = useState(false);
  const [habitSchedules, setHabitSchedules] = useState<Record<string, number[]>>({});
  // Today's habit row, loaded independently of the browsed month so the pinned
  // "Today" strip always reflects today even while paging the calendar.
  const [todayHabit, setTodayHabit] = useState<HabitEntry | null>(null);
  const [habitStreaks, setHabitStreaks] = useState<Record<string, number>>({});
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  // The Track tab's own single global Focus note — day-independent, and entirely
  // separate from the Vision tab's Focus (that one lives in vision_settings.focus_note).
  // Stored in vision_settings.track_focus_note; seeded from localStorage so it shows
  // instantly before the network read lands.
  const [focusNote, setFocusNote] = useState(() =>
    typeof localStorage !== 'undefined' ? localStorage.getItem('track_focus_note') || '' : ''
  );
  // Last-committed focus text, so an edit can be captured as a single before/after
  // step on the undo stack.
  const focusBaselineRef = useRef(
    typeof localStorage !== 'undefined' ? localStorage.getItem('track_focus_note') || '' : ''
  );

  const currentDayString = `${currentMonth.getFullYear()}-${String(currentMonth.getMonth() + 1).padStart(2, '0')}-${String(selectedDay).padStart(2, '0')}`;

  const showFeedback = useCallback((type: 'success' | 'error', message: string) => {
    setFeedback({ type, message });
    setFeedbackVisible(true);
    setTimeout(() => setFeedbackVisible(false), 2500);
    setTimeout(() => setFeedback(null), 3000);
  }, []);

  useEffect(() => {
    loadMonthData();
    loadSessions();
    loadHabitData();
    loadHabitSchedules();
    loadFocus();
    updateUndoRedoState();
  }, [currentMonth]);

  useEffect(() => {
    loadSessions();
    loadCurrentHabit();
    loadFocus();
    updateUndoRedoState();
  }, [selectedDay]);

  // The "Today" strip is month-independent: load today's row once on mount.
  useEffect(() => {
    loadTodayHabit();
  }, []);

  // Recompute streaks whenever the schedules land (they decide which days count).
  useEffect(() => {
    loadHabitStreaks();
  }, [habitSchedules]);

  const handleUndo = useCallback(async () => {
    if (!undoManager.canUndo()) return;
    if (await undoManager.undo()) {
      await loadSessions();
      await loadMonthData();
      await loadFocus();
      await loadCurrentHabit();
      await loadHabitData();
      await loadTodayHabit();
      await loadHabitStreaks();
      updateUndoRedoState();
      showFeedback('success', 'Undone');
    }
  }, [currentDayString]);

  const handleRedo = useCallback(async () => {
    if (!undoManager.canRedo()) return;
    if (await undoManager.redo()) {
      await loadSessions();
      await loadMonthData();
      await loadFocus();
      await loadCurrentHabit();
      await loadHabitData();
      await loadTodayHabit();
      await loadHabitStreaks();
      updateUndoRedoState();
      showFeedback('success', 'Redone');
    }
  }, [currentDayString]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      const isMod = e.metaKey || e.ctrlKey;
      if (isMod && e.key === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if (isMod && e.key === 'z' && e.shiftKey) {
        e.preventDefault();
        handleRedo();
      } else if (isMod && e.key === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleUndo, handleRedo]);

  const updateUndoRedoState = () => {
    setCanUndo(undoManager.canUndo());
    setCanRedo(undoManager.canRedo());
  };

  const loadHabitSchedules = async () => {
    try {
      const entries = await db.habitSchedules.getAll();
      const map: Record<string, number[]> = {};
      entries.forEach(e => { map[e.habit_key] = e.active_days; });
      setHabitSchedules(map);
    } catch {
      // Table might not exist yet
    }
  };

  const handleScheduleUpdate = async (habitKey: string, activeDays: number[]) => {
    try {
      await db.habitSchedules.upsert(habitKey, activeDays);
      setHabitSchedules(prev => ({ ...prev, [habitKey]: activeDays }));
    } catch (err) {
      console.error('Error updating schedule:', err);
    }
  };

  const loadTodayHabit = async () => {
    try {
      setTodayHabit(await db.habits.getByDate(todayStr()));
    } catch {
      // Table might not exist yet
    }
  };

  // Streaks are derived from a ~90-day window held in a ref so a tap can
  // recompute them locally (no network round-trip per tap).
  const habitHistoryRef = useRef<Map<string, HabitEntry>>(new Map());

  const recomputeStreaks = useCallback(() => {
    const map = habitHistoryRef.current;
    setHabitStreaks({
      prayer: computeStreak(map, 'prayer', habitSchedules, allPrayersDone),
      gym: computeStreak(map, 'gym', habitSchedules, e => !!e?.gym),
      outreach: computeStreak(map, 'outreach', habitSchedules, e => !!e?.outreach),
      learn: computeStreak(map, 'learn', habitSchedules, e => !!e?.learn),
    });
  }, [habitSchedules]);

  const loadHabitStreaks = async () => {
    try {
      const today = new Date();
      const start = new Date(today);
      start.setDate(start.getDate() - 89); // ~90-day window
      const entries = await db.habits.getByDateRange(toDateStr(start), toDateStr(today));
      habitHistoryRef.current = new Map(entries.map(e => [e.date, e]));
      recomputeStreaks();
    } catch {
      // Table might not exist yet
    }
  };

  // One-tap toggle from the pinned "Today" strip. Optimistic: the UI and
  // streaks update instantly from local state, and the DB write happens in the
  // background (fire-and-forget). Always targets today's row regardless of which
  // day/month the calendar shows, and reuses the existing habit_toggle undo
  // action so a tap is Ctrl/Cmd+Z-undoable like calendar ticks.
  const handleTodayHabitToggle = (field: HabitField) => {
    const today = todayStr();
    const current = todayHabit;
    const newValue = !(current?.[field] || false);
    const optimistic: HabitEntry = {
      ...(current ?? emptyHabitEntry(today)),
      [field]: newValue,
    };

    // Instant local update — no await.
    setTodayHabit(optimistic);
    setHabitMap(prev => new Map(prev).set(today, optimistic));
    if (today === currentDayString) setCurrentHabit(optimistic);
    habitHistoryRef.current.set(today, optimistic);
    recomputeStreaks();

    undoManager.addToUndoHistory({
      type: 'habit_toggle',
      date: today,
      field: field as string,
      prev: !newValue,
      timestamp: Date.now(),
    });
    updateUndoRedoState();

    // Persist in the background; only the one toggled column is sent so quick
    // successive taps never clobber each other.
    db.habits
      .upsert({ date: today, [field]: newValue })
      .catch(err => {
        console.error('Error saving habit:', err);
        showFeedback('error', "Couldn't save — check your connection");
      });
  };

  const loadHabitData = async () => {
    const year = currentMonth.getFullYear();
    const month = currentMonth.getMonth();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const startDate = `${year}-${String(month + 1).padStart(2, '0')}-01`;
    const endDate = `${year}-${String(month + 1).padStart(2, '0')}-${daysInMonth}`;

    try {
      const entries = await db.habits.getByDateRange(startDate, endDate);
      const map = new Map(entries.map(e => [e.date, e]));
      setHabitMap(map);
      setCurrentHabit(map.get(currentDayString) || null);
    } catch {
      // Table might not exist yet
    }
  };

  const loadFocus = async () => {
    try {
      const s = await db.visionSettings.get();
      const note = s?.track_focus_note ?? '';
      setFocusNote(note);
      localStorage.setItem('track_focus_note', note);
      focusBaselineRef.current = note;
    } catch {
      // Keep whatever the localStorage seed gave us rather than blanking it out.
    }
  };

  const updateFocusNote = (text: string, persist: boolean) => {
    setFocusNote(text);
    localStorage.setItem('track_focus_note', text);
    if (persist) {
      // Record one undo step per committed edit (Done/blur), not per keystroke.
      if (text !== focusBaselineRef.current) {
        undoManager.addToUndoHistory({
          type: 'focus_update',
          scope: 'track',
          before: focusBaselineRef.current,
          after: text,
          timestamp: Date.now(),
        });
        focusBaselineRef.current = text;
        updateUndoRedoState();
      }
      db.visionSettings
        .upsert({ track_focus_note: text })
        .catch(() => showFeedback('error', 'Could not save — run the track_focus_note migration'));
    }
  };

  const loadCurrentHabit = async () => {
    try {
      const entry = await db.habits.getByDate(currentDayString);
      setCurrentHabit(entry);
    } catch {
      // Table might not exist yet
    }
  };

  const handleHabitToggle = async (field: keyof HabitEntry) => {
    try {
      const current = currentHabit;
      const newValue = !(current?.[field] || false);
      const updated = await db.habits.upsert({
        date: currentDayString,
        [field]: newValue,
        ...(current ? {} : {
          prayer_fajr: false,
          prayer_dhuhr: false,
          prayer_asr: false,
          prayer_maghrib: false,
          prayer_isha: false,
          gym: false,
          outreach: false,
          learn: false,
        }),
        [field]: newValue,
      });
      setCurrentHabit(updated);
      setHabitMap(prev => new Map(prev).set(currentDayString, updated));
      // Keep the pinned "Today" strip + streaks in sync when editing today.
      if (currentDayString === todayStr()) {
        setTodayHabit(updated);
        habitHistoryRef.current.set(currentDayString, updated);
        recomputeStreaks();
      }
      // Record one undo step per toggle so habit ticks join the undo/redo stack.
      undoManager.addToUndoHistory({
        type: 'habit_toggle',
        date: currentDayString,
        field: field as string,
        prev: !newValue,
        timestamp: Date.now(),
      });
      updateUndoRedoState();
    } catch (err) {
      console.error('Error toggling habit:', err);
    }
  };

  const loadMonthData = async () => {
    const year = currentMonth.getFullYear();
    const month = currentMonth.getMonth();
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    const startDate = `${year}-${String(month + 1).padStart(2, '0')}-01`;
    const endDate = `${year}-${String(month + 1).padStart(2, '0')}-${daysInMonth}`;

    const summaries = await db.summaries.getByDateRange(startDate, endDate);
    const summaryMap = new Map(
      summaries.map((s) => [new Date(s.date).getDate(), s.total_hours])
    );

    const data: DayData[] = [];

    for (let day = 1; day <= daysInMonth; day++) {
      const hours = summaryMap.get(day) || 0;
      const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

      let color = 'gray';
      if (hours > 0) {
        if (hours >= 10) color = 'bright-green';
        else if (hours >= 8) color = 'green';
        else if (hours >= 5) color = 'yellow';
        else color = 'red';
      }

      data.push({ day, hours, color, date: dateStr });
    }

    setMonthData(data);
  };

  const loadSessions = async () => {
    const data = await db.sessions.getByDate(currentDayString);

    if (data.length > 0) {
      const sorted = data.sort((a, b) => a.start_time - b.start_time);
      setSessions(sorted);
      const total = sorted.reduce(
        (sum, session) => sum + (session.end_time - session.start_time),
        0
      );
      setWorkedHours(total);
      checkMilestone(total);
    } else {
      setSessions([]);
      setWorkedHours(0);
    }
  };

  // A timer stopped from outside (asking Claude, another device) has just logged a session.
  const reloadRef = useRef(() => {});
  reloadRef.current = () => {
    loadSessions().catch(() => {});
    loadMonthData().catch(() => {});
  };
  useEffect(() => {
    const reload = () => reloadRef.current();
    window.addEventListener(TIMER_EVENT, reload);
    return () => window.removeEventListener(TIMER_EVENT, reload);
  }, []);

  const checkMilestone = async (hours: number) => {
    const milestones = [3, 6, 8, 10, 13];
    const previousHours = workedHours;

    for (const milestone of milestones) {
      if (previousHours < milestone && hours >= milestone) {
        const randomQuote = await db.quotes.getRandom();
        setMilestoneQuote(randomQuote);
        setShowQuote(true);
        setTimeout(() => setShowQuote(false), 10000);
        break;
      }
    }
  };

  const handleAddSession = async (sessionData: {
    start_time: number;
    end_time: number;
    label: string;
    color: string;
  }) => {
    setIsAdding(true);

    try {
      const newSession = await db.sessions.add({
        date: currentDayString,
        ...sessionData,
      });

      undoManager.addToUndoHistory({
        type: 'add_session',
        sessionData: newSession,
        timestamp: Date.now(),
      });

      const allSessionsForDay = await db.sessions.getByDate(currentDayString);
      const newTotal = allSessionsForDay.reduce(
        (sum, session) => sum + (session.end_time - session.start_time),
        0
      );

      await db.summaries.upsert({
        date: currentDayString,
        total_hours: newTotal,
      });

      showFeedback('success', 'Session added');

      await loadSessions();
      await loadMonthData();
      updateUndoRedoState();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('Error adding session:', err);
      showFeedback('error', message);
    } finally {
      setIsAdding(false);
    }
  };

  // Edit a logged block in place (change its mode/colour + label, or its times).
  const handleEditSession = async (
    sessionId: string,
    patch: { start_time?: number; end_time?: number; label?: string; color?: string }
  ) => {
    try {
      const before = sessions.find((s) => s.id === sessionId);
      if (!before) return;

      const updated = await db.sessions.update(sessionId, patch);

      undoManager.addToUndoHistory({
        type: 'edit_session',
        before,
        after: updated,
        timestamp: Date.now(),
      });

      // Recompute the day's total in case the times changed.
      const allSessionsForDay = await db.sessions.getByDate(currentDayString);
      const newTotal = allSessionsForDay.reduce(
        (sum, session) => sum + (session.end_time - session.start_time),
        0
      );
      await db.summaries.upsert({ date: currentDayString, total_hours: newTotal });

      showFeedback('success', 'Session updated');

      await loadSessions();
      await loadMonthData();
      updateUndoRedoState();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('Error updating session:', err);
      showFeedback('error', message);
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      const sessionToDelete = sessions.find((s) => s.id === sessionId);
      if (!sessionToDelete) return;

      undoManager.addToUndoHistory({
        type: 'delete_session',
        sessionData: sessionToDelete,
        timestamp: Date.now(),
      });

      await db.sessions.delete(sessionId);

      const allSessionsForDay = await db.sessions.getByDate(currentDayString);
      const newTotal = allSessionsForDay.reduce(
        (sum, session) => sum + (session.end_time - session.start_time),
        0
      );

      await db.summaries.upsert({
        date: currentDayString,
        total_hours: newTotal,
      });

      showFeedback('success', 'Session deleted');

      await loadSessions();
      await loadMonthData();
      updateUndoRedoState();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('Error deleting session:', err);
      showFeedback('error', message);
    }
  };

  const todayDay = new Date().getDate();

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Toast notification */}
      {feedback && (
        <div className={`fixed bottom-6 right-6 z-[60] ${feedbackVisible ? 'animate-toast-in' : 'opacity-0 pointer-events-none'} transition-opacity duration-300`}>
          <div className={`flex items-center gap-3 px-4 py-3 rounded-xl shadow-lg text-sm font-medium ${
            feedback.type === 'success'
              ? 'bg-emerald-600 text-white'
              : 'bg-red-600 text-white'
          }`}>
            {feedback.message}
            <button onClick={() => setFeedbackVisible(false)} className="opacity-70 hover:opacity-100">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Pinned "Today" strip — one-tap recurring-habit completion, always
          showing today regardless of the browsed calendar month. */}
      <TodayHabits
        habit={todayHabit}
        schedules={habitSchedules}
        streaks={habitStreaks}
        onToggle={handleTodayHabitToggle}
      />

      {/* Toolbar — Undo/Redo plus the global Focus note pill, kept out of the
          calendar so it never overlaps the days. */}
      <div className="flex items-center gap-2 justify-end">
        {(canUndo || canRedo) && (
          <>
            <button
              onClick={handleUndo}
              disabled={!canUndo}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-stone-200 hover:bg-stone-300 disabled:opacity-30 disabled:cursor-not-allowed rounded-lg text-sm font-medium ink-text transition-colors paper-border"
              title="Undo (Ctrl+Z)"
            >
              <Undo2 className="w-4 h-4" />
              <span className="hidden sm:inline">Undo</span>
            </button>
            <button
              onClick={handleRedo}
              disabled={!canRedo}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-stone-200 hover:bg-stone-300 disabled:opacity-30 disabled:cursor-not-allowed rounded-lg text-sm font-medium ink-text transition-colors paper-border"
              title="Redo (Ctrl+Shift+Z)"
            >
              <Redo2 className="w-4 h-4" />
              <span className="hidden sm:inline">Redo</span>
            </button>
          </>
        )}
        {!habitViewOpen && (
          <TodayFocus text={focusNote} onChange={updateFocusNote} />
        )}
      </div>

      <div className="relative">
        <MonthOverview
          monthData={monthData}
          selectedDay={selectedDay}
          onDayClick={setSelectedDay}
          todayDay={todayDay}
          currentMonth={currentMonth}
          habitData={habitMap}
          currentHabit={currentHabit}
          onHabitToggle={handleHabitToggle}
          habitSchedules={habitSchedules}
        />

        {/* Buttons pinned to right edge */}
        <div className="absolute top-2 -right-1 sm:top-1/2 sm:-translate-y-1/2 sm:-right-5 z-20 flex flex-col gap-2">
          <button
            onClick={() => setHabitViewOpen(!habitViewOpen)}
            className={`
              w-8 h-8 sm:w-10 sm:h-10 rounded-full flex items-center justify-center
              transition-all duration-300 shadow-lg
              ${habitViewOpen
                ? 'bg-amber-700 hover:bg-amber-800 text-white'
                : 'bg-amber-600 hover:bg-amber-700 text-white'
              }
            `}
          >
            {habitViewOpen
              ? <ChevronRight className="w-4 h-4 sm:w-5 sm:h-5" />
              : <ChevronLeft className="w-4 h-4 sm:w-5 sm:h-5" />
            }
          </button>
          <button
            onClick={() => setScheduleModalOpen(true)}
            className="w-8 h-8 sm:w-10 sm:h-10 rounded-full flex items-center justify-center transition-all duration-300 shadow-lg bg-stone-600 hover:bg-stone-700 text-white"
          >
            <Settings className="w-4 h-4 sm:w-5 sm:h-5" />
          </button>
        </div>

        {/* Overlay on top of calendar */}
        {habitViewOpen && (
          <div
            className="absolute inset-0 z-10 rounded-2xl overflow-hidden"
            style={{ animation: 'habitOverlayIn 0.3s cubic-bezier(0.16, 1, 0.3, 1)' }}
          >
            <HabitMonthView currentMonth={currentMonth} habitData={habitMap} habitSchedules={habitSchedules} />
            <style>{`
              @keyframes habitOverlayIn {
                from { opacity: 0; transform: translateX(30px); }
                to { opacity: 1; transform: translateX(0); }
              }
            `}</style>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6 items-stretch">
        <TodayTasks />
        <Scoreboard />
      </div>

      <CoachCard />

      <MotivationalQuote workedHours={workedHours} />

      <DaySummary workedHours={workedHours} targetHours={10} />

      <TimelineGraph
        sessions={sessions}
        currentDay={currentDayString}
        onDeleteSession={handleDeleteSession}
        onEditSession={handleEditSession}
      />

      <ControlsPanel
        onAddSession={handleAddSession}
        isLoading={isAdding}
        sessions={sessions}
        currentDay={currentDayString}
      />

      <MilestoneQuote quote={milestoneQuote} show={showQuote} />

      {scheduleModalOpen && (
        <HabitScheduleModal
          schedules={habitSchedules}
          onUpdate={handleScheduleUpdate}
          onClose={() => setScheduleModalOpen(false)}
        />
      )}
    </div>
  );
}
