import { useState, useEffect, useRef } from 'react';
import { db } from './lib/database';
import { startLiveTimerSync } from './lib/liveTimer';
import { undoManager } from './lib/undoManager';
import type { FocusPillar, StrategistStage } from './types';
import Navigation from './components/Navigation';
import TrackTab from './components/TrackTab';
import StatisticsTab from './components/StatisticsTab';
import VisionTab from './components/VisionTab';
import CreativeStrategistTab from './components/CreativeStrategistTab';
import { normalizeStrategist, activeStageName, STRATEGIST_LS_KEY } from './lib/strategist';

// Always work with exactly three focus pillars, whatever the stored array looks like.
function normalizePillars(raw: unknown): FocusPillar[] {
  const arr = Array.isArray(raw) ? raw : [];
  return Array.from({ length: 3 }, (_, i) => {
    const p = arr[i] as Partial<FocusPillar> | undefined;
    return {
      title: typeof p?.title === 'string' ? p.title : '',
      body: typeof p?.body === 'string' ? p.body : '',
    };
  });
}

function App() {
  const [activeTab, setActiveTab] = useState<'track' | 'statistics' | 'vision' | 'strategist'>('track');
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [streakDays, setStreakDays] = useState(0);

  // Follow a timer started or stopped elsewhere (asking Claude, another device) on every tab.
  useEffect(() => startLiveTimerSync(), []);

  // The active Creative Strategist stage names the nav tab. Owned here so the
  // label shows on every tab; kept in sync with the tab via localStorage (seed)
  // + the 'strategist:stageschanged' window event (live, same bridge as pillars).
  const [strategistStages, setStrategistStages] = useState<StrategistStage[]>(() => {
    try {
      return normalizeStrategist(JSON.parse(localStorage.getItem(STRATEGIST_LS_KEY) || '{}')).stages;
    } catch {
      return normalizeStrategist({}).stages;
    }
  });

  useEffect(() => {
    db.visionSettings
      .get()
      .then((s) => {
        if (s?.strategist != null) setStrategistStages(normalizeStrategist(s.strategist).stages);
      })
      .catch(() => {});
    const onStages = (e: Event) =>
      setStrategistStages(normalizeStrategist({ stages: (e as CustomEvent).detail }).stages);
    window.addEventListener('strategist:stageschanged', onStages);
    return () => window.removeEventListener('strategist:stageschanged', onStages);
  }, []);

  // The 3 focus pillars in the Vision nav bar. Seed from localStorage for an
  // instant paint, then reconcile with Supabase.
  const [focusPillars, setFocusPillars] = useState<FocusPillar[]>(() => {
    try {
      return normalizePillars(JSON.parse(localStorage.getItem('vision_focus_pillars') || '[]'));
    } catch {
      return normalizePillars([]);
    }
  });
  const pillarsSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    db.visionSettings
      .get()
      .then((s) => {
        if (s?.focus_pillars != null) setFocusPillars(normalizePillars(s.focus_pillars));
      })
      .catch(() => {});
  }, []);

  // Undo/redo of a pillar edit runs through undoManager, which writes the DB and
  // fires this event with the resulting array — mirror it into our live state +
  // localStorage so the nav updates at once (no re-recording; this isn't an edit).
  useEffect(() => {
    const onSet = (e: Event) => {
      const next = normalizePillars((e as CustomEvent).detail);
      // Cancel any in-flight autosave so it can't overwrite the undone value.
      if (pillarsSaveTimer.current) clearTimeout(pillarsSaveTimer.current);
      setFocusPillars(next);
      localStorage.setItem('vision_focus_pillars', JSON.stringify(next));
    };
    window.addEventListener('focuspillars:set', onSet);
    return () => window.removeEventListener('focuspillars:set', onSet);
  }, []);

  // Update immediately for a snappy UI + localStorage, and debounce the DB write.
  const updateFocusPillars = (next: FocusPillar[]) => {
    setFocusPillars(next);
    localStorage.setItem('vision_focus_pillars', JSON.stringify(next));
    if (pillarsSaveTimer.current) clearTimeout(pillarsSaveTimer.current);
    pillarsSaveTimer.current = setTimeout(() => {
      db.visionSettings
        .upsert({ focus_pillars: next })
        .catch(() => {});
    }, 600);
  };

  // Record one undo step per pillar edit session (fired when the popover closes on a
  // real change). `undostack:changed` lets the Vision tab refresh its undo buttons.
  const recordPillarUndo = (before: FocusPillar[], after: FocusPillar[]) => {
    undoManager.addToUndoHistory({ type: 'pillar_update', before, after, timestamp: Date.now() });
    window.dispatchEvent(new Event('undostack:changed'));
  };

  useEffect(() => {
    calculateStreak();
  }, [currentMonth]);

  const calculateStreak = async () => {
    const today = new Date();
    const yearAgo = new Date(today);
    yearAgo.setDate(yearAgo.getDate() - 365);

    const toDateStr = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    const summaries = await db.summaries.getByDateRange(toDateStr(yearAgo), toDateStr(today));
    const goodDays = new Set(
      summaries.filter(s => s.total_hours >= 8).map(s => s.date)
    );

    let streak = 0;
    const checkDate = new Date(today);
    for (let i = 0; i < 365; i++) {
      if (goodDays.has(toDateStr(checkDate))) {
        streak++;
        checkDate.setDate(checkDate.getDate() - 1);
      } else {
        break;
      }
    }

    setStreakDays(streak);
  };

  const handleMonthChange = (direction: 'prev' | 'next') => {
    setCurrentMonth((prev) => {
      const newDate = new Date(prev);
      if (direction === 'prev') {
        newDate.setMonth(newDate.getMonth() - 1);
      } else {
        newDate.setMonth(newDate.getMonth() + 1);
      }
      return newDate;
    });
  };

  const canGoNext = () => {
    const today = new Date();
    return (
      currentMonth.getFullYear() < today.getFullYear() ||
      (currentMonth.getFullYear() === today.getFullYear() &&
        currentMonth.getMonth() < today.getMonth())
    );
  };

  const getMonthDisplay = () => {
    return currentMonth.toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric',
    });
  };

  return (
    <div className="min-h-screen paper-texture">
      {/* App-wide ambient wash — tints the whole canvas to the running Track
          mode's color. Fixed + composited so it fades smoothly. Sits behind all
          content (z-index:-1) so it only shows in the black gaps between cards. */}
      <div className="mode-ambient" aria-hidden="true" />

      <Navigation
        activeTab={activeTab}
        onTabChange={setActiveTab}
        currentMonth={getMonthDisplay()}
        onMonthChange={handleMonthChange}
        streakDays={streakDays}
        canGoNext={canGoNext()}
        focusPillars={focusPillars}
        onFocusPillarsChange={updateFocusPillars}
        onCommitPillars={recordPillarUndo}
        strategistLabel={activeStageName(strategistStages)}
      />

      {activeTab === 'vision' ? (
        <VisionTab />
      ) : activeTab === 'strategist' ? (
        <CreativeStrategistTab />
      ) : (
        <main
          className="relative pb-12 px-3 sm:px-6 lg:px-8 max-w-[1400px] mx-auto"
          style={{ paddingTop: 'var(--nav-h, calc(100px + env(safe-area-inset-top)))' }}
        >
          {activeTab === 'track' && <TrackTab currentMonth={currentMonth} />}
          {activeTab === 'statistics' && <StatisticsTab currentMonth={currentMonth} />}
        </main>
      )}
    </div>
  );
}

export default App;
