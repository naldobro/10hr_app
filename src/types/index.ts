export interface WorkSession {
  id: string;
  user_id: string;
  date: string;
  start_time: number;
  end_time: number;
  label: string;
  color: string;
  created_at: string;
}

export interface DailySummary {
  id: string;
  user_id: string;
  date: string;
  total_hours: number;
  milestone_quotes_shown: string[];
  /** Free-text "what I'm focusing on today" note, shown in the Track Focus card. */
  focus_note: string;
  updated_at: string;
}


export interface HabitEntry {
  id: string;
  user_id: string;
  date: string;
  prayer_fajr: boolean;
  prayer_dhuhr: boolean;
  prayer_asr: boolean;
  prayer_maghrib: boolean;
  prayer_isha: boolean;
  gym: boolean;
  outreach: boolean;
  learn: boolean;
  created_at: string;
  updated_at: string;
}

export interface HabitSchedule {
  id: string;
  user_id: string;
  habit_key: string;
  active_days: number[];
  created_at: string;
  updated_at: string;
}

export interface DayData {
  day: number;
  hours: number;
  color: string;
  date: string;
}

export interface GoalStep {
  text: string;
  done: boolean;
}

export interface VisionGoal {
  id: string;
  user_id: string;
  kind: 'goal' | 'milestone';
  goal_id: string | null;
  title: string;
  target: string;
  note: string;
  color: string;
  deadline: string | null;
  done: boolean;
  /** Legacy: no longer used since milestones became their own items. */
  steps?: GoalStep[];
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface VisionSnapshot {
  id: string;
  user_id: string;
  date: string;
  data: VisionGoal[];
  created_at: string;
}

export interface Emotion {
  id: string;
  text: string;
  color: string;
}

export interface VisionTopic {
  id: string;
  user_id: string;
  title: string;
  color: string;
  emotions: Emotion[];
  sort_order: number;
  created_at: string;
  updated_at: string;
}

/**
 * A free-floating item on a Stage Book page. `kind` drives the look:
 * `focus` = what to lean into (green), `avoid` = what to steer clear of (red),
 * `note` = a plain draggable text note (no chip). `x`/`y` are fractions (0..1)
 * of the page canvas so items stay put on resize.
 */
export interface StageBubble {
  id: string;
  text: string;
  kind: 'focus' | 'avoid' | 'note';
  x: number;
  y: number;
}

/** One of the three identity stages of the Creative Strategist tab. The active
 * stage (first not-done) drives the tab's name: Creative Strategist → Business →
 * Enlightenment. `target` is the condition to reach it (e.g. "₹1cr in bank"). */
export interface StrategistStage {
  name: string;
  target: string;
  /** Optional "time limit" for the stage, as 'YYYY-MM-DD'. */
  deadline: string | null;
  done: boolean;
  /** Free-form bullet points — the specific thought process for this stage. */
  bullets?: string[];
}

/** A single todo on the Creative Strategist weekly/monthly goals checklists. */
export interface StrategistGoal {
  id: string;
  text: string;
  done: boolean;
  /** 'top' = the #1 priority (pinned first), 'side' = optional side task; unset = a main goal. */
  tier?: 'top' | 'side';
}

/** A free-floating text box on the Creative Strategist notes canvas. `x`/`y` are
 * fractions (0..1) of the page so boxes keep their spot on resize (mirrors
 * StageBubble). `color` is a hex accent for the box text. */
export interface StrategistNote {
  id: string;
  text: string;
  x: number;
  y: number;
  color: string;
}

/** Everything the Creative Strategist tab stores, kept as one blob in
 * `vision_settings.strategist` (same grab-bag convention as stage_bubbles). */
export interface StrategistState {
  /** The 3 identity stages; normalised to length 3 in the UI. */
  stages: StrategistStage[];
  /** Auto-planner page map: week-start 'YYYY-MM-DD' (Monday) → VisionDoc id. */
  weeks: Record<string, string>;
  goals: { weekly: StrategistGoal[]; monthly: StrategistGoal[] };
  notes: StrategistNote[];
}

/** One of the three "focus things" pinned to the Vision nav bar. */
export interface FocusPillar {
  /** Short heading shown on the pill (the topic). */
  title: string;
  /** Longer note revealed when the pill is expanded. */
  body: string;
}

export interface VisionSettings {
  user_id: string;
  reflections_title: string;
  reflections_subtitle: string;
  /** Free-text "what I'm focusing on right now" note, shown in the Vision Focus card. */
  focus_note: string;
  /** Free-text diary — goals & progression — shown under the Focus card. Paper-styled. */
  diary_note: string;
  /** Per-notebook display metadata for the Planner gallery, keyed by notebook name. */
  planner_notebooks: Record<string, { color?: string; order?: number; pinnedName?: string }>;
  /** Stage Book focus bubbles, keyed by goal (stage) id. */
  stage_bubbles: Record<string, StageBubble[]>;
  /** Separate global Focus note for the Track tab, day-independent. Distinct from focus_note. */
  track_focus_note: string;
  /** The 3 focus pillars shown in the Vision nav bar. Always normalised to length 3 in the UI. */
  focus_pillars: FocusPillar[];
  /** All Creative Strategist tab state (stages, auto-planner week map, goals, notes). */
  strategist: StrategistState;
  /** Coach check-in messages written by the scheduled Claude runs (newest last, capped). */
  coach?: CoachMessage[];
  /** The running Track timer, mirrored for the local coach nudger (null when stopped). */
  live_timer?: { start: number; mode: string } | null;
  /** Today's spoken nudge lines, written by the morning check-in. */
  coach_nudges?: { date?: string; lines?: string[] };
  /** Scoreboard targets (own column so strategist writes never clobber them). */
  progress_targets?: ProgressTargets;
  updated_at: string;
}

/** One thing done toward the goals (append-only; n may be negative to correct). */
export interface ProgressEntry {
  id: string;
  date: string; // local YYYY-MM-DD
  kind: string; // gig | networking | call | client | batch | trial | test
  n: number;
  note: string;
  created_at: string;
}

export interface ProgressTargets {
  week?: { gig_per_day?: number; networking?: number; client?: number; [k: string]: number | undefined };
  month?: { networking?: number; [k: string]: number | undefined };
}

export interface CoachMessage {
  id: string;
  /** ISO timestamp the message was written. */
  at: string;
  /** Which check-in wrote it: morning / midday / evening / night (or any label). */
  slot: string;
  text: string;
}

export interface VisionDoc {
  id: string;
  user_id: string;
  /** Notebook this doc belongs to. The built-in month-based one is 'Planner'; others are freeform. */
  notebook: string;
  /** Calendar month this doc belongs to, as 'YYYY-MM' (empty for freeform notebooks). */
  month: string;
  title: string;
  /** Top "objectives / to-do" section, rich text (HTML). */
  summary: string;
  /** Main body, rich text (HTML). */
  content: string;
  /** Accent color (hex). */
  color: string;
  sort_order: number;
  /** When set, the doc is in the Trash (soft-deleted) rather than gone. */
  deleted_at?: string | null;
  created_at: string;
  updated_at: string;
}

/** A point-in-time copy of a planner page, for recovery. */
export interface VisionDocSnapshot {
  id: string;
  doc_id: string;
  user_id: string;
  title: string;
  summary: string;
  content: string;
  created_at: string;
}
