import { supabase } from './supabase';
import {
  WorkSession,
  DailySummary,
  HabitEntry,
  HabitSchedule,
  VisionGoal,
  VisionSnapshot,
  VisionTopic,
  VisionSettings,
  VisionDoc,
  VisionDocSnapshot,
  ProgressEntry,
  ProgressTargets,
} from '../types';

const snapshotRow = (g: VisionGoal) => ({
  id: g.id,
  user_id: SINGLE_USER_ID,
  kind: g.kind,
  goal_id: g.goal_id,
  title: g.title,
  target: g.target,
  note: g.note,
  color: g.color,
  deadline: g.deadline,
  done: g.done,
  sort_order: g.sort_order,
});

const SINGLE_USER_ID = 'single-user';

// File extensions for the image types the planner produces / accepts.
const IMG_EXT: Record<string, string> = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
};

export const db = {
  sessions: {
    getAll: async (): Promise<WorkSession[]> => {
      const { data, error } = await supabase
        .from('work_sessions')
        .select('*')
        .order('date', { ascending: false });

      if (error) throw error;
      return data || [];
    },

    getByDate: async (date: string): Promise<WorkSession[]> => {
      const { data, error } = await supabase
        .from('work_sessions')
        .select('*')
        .eq('date', date)
        .order('start_time', { ascending: true });

      if (error) throw error;
      return data || [];
    },

    add: async (session: Omit<WorkSession, 'id' | 'user_id' | 'created_at'>): Promise<WorkSession> => {
      const { data, error } = await supabase
        .from('work_sessions')
        .insert([{ ...session, user_id: SINGLE_USER_ID }])
        .select()
        .single();

      if (error) throw error;
      return data;
    },

    update: async (
      id: string,
      patch: Partial<Pick<WorkSession, 'start_time' | 'end_time' | 'label' | 'color'>>
    ): Promise<WorkSession> => {
      const { data, error } = await supabase
        .from('work_sessions')
        .update(patch)
        .eq('id', id)
        .select()
        .single();

      if (error) throw error;
      return data;
    },

    delete: async (id: string): Promise<void> => {
      const { error } = await supabase
        .from('work_sessions')
        .delete()
        .eq('id', id);

      if (error) throw error;
    },

    getByDateRange: async (startDate: string, endDate: string): Promise<WorkSession[]> => {
      const { data, error } = await supabase
        .from('work_sessions')
        .select('*')
        .gte('date', startDate)
        .lte('date', endDate)
        .order('start_time', { ascending: true });

      if (error) throw error;
      return data || [];
    },

    getById: async (id: string): Promise<WorkSession | null> => {
      const { data, error } = await supabase
        .from('work_sessions')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (error) throw error;
      return data;
    },
  },

  summaries: {
    getAll: async (): Promise<DailySummary[]> => {
      const { data, error } = await supabase
        .from('daily_summaries')
        .select('*')
        .order('date', { ascending: false });

      if (error) throw error;
      return data || [];
    },

    getByDateRange: async (startDate: string, endDate: string): Promise<DailySummary[]> => {
      const { data, error } = await supabase
        .from('daily_summaries')
        .select('*')
        .gte('date', startDate)
        .lte('date', endDate)
        .order('date', { ascending: true });

      if (error) throw error;
      return data || [];
    },

    getByDate: async (date: string): Promise<DailySummary | null> => {
      const { data, error } = await supabase
        .from('daily_summaries')
        .select('*')
        .eq('date', date)
        .maybeSingle();

      if (error) throw error;
      return data;
    },

    upsert: async (summary: { date: string; total_hours: number; milestone_quotes_shown?: string[] }): Promise<void> => {
      const { error } = await supabase
        .from('daily_summaries')
        .upsert({
          user_id: SINGLE_USER_ID,
          date: summary.date,
          total_hours: summary.total_hours,
          milestone_quotes_shown: summary.milestone_quotes_shown || [],
          updated_at: new Date().toISOString(),
        }, {
          onConflict: 'user_id,date',
        });

      if (error) throw error;
    },

    // Persist only the focus note, leaving total_hours / milestone state untouched.
    setFocus: async (date: string, focus_note: string): Promise<void> => {
      const { error } = await supabase
        .from('daily_summaries')
        .upsert({
          user_id: SINGLE_USER_ID,
          date,
          focus_note,
          updated_at: new Date().toISOString(),
        }, {
          onConflict: 'user_id,date',
        });

      if (error) throw error;
    },
  },

  habits: {
    getByDate: async (date: string): Promise<HabitEntry | null> => {
      const { data, error } = await supabase
        .from('habit_entries')
        .select('*')
        .eq('date', date)
        .maybeSingle();

      if (error) throw error;
      return data;
    },

    getByDateRange: async (startDate: string, endDate: string): Promise<HabitEntry[]> => {
      const { data, error } = await supabase
        .from('habit_entries')
        .select('*')
        .gte('date', startDate)
        .lte('date', endDate);

      if (error) throw error;
      return data || [];
    },

    upsert: async (entry: Partial<HabitEntry> & { date: string }): Promise<HabitEntry> => {
      const { data, error } = await supabase
        .from('habit_entries')
        .upsert({
          user_id: SINGLE_USER_ID,
          ...entry,
          updated_at: new Date().toISOString(),
        }, {
          onConflict: 'user_id,date',
        })
        .select()
        .single();

      if (error) throw error;
      return data;
    },
  },

  habitSchedules: {
    getAll: async (): Promise<HabitSchedule[]> => {
      const { data, error } = await supabase
        .from('habit_schedules')
        .select('*')
        .eq('user_id', SINGLE_USER_ID);

      if (error) throw error;
      return data || [];
    },

    upsert: async (habitKey: string, activeDays: number[]): Promise<HabitSchedule> => {
      const { data, error } = await supabase
        .from('habit_schedules')
        .upsert({
          user_id: SINGLE_USER_ID,
          habit_key: habitKey,
          active_days: activeDays,
          updated_at: new Date().toISOString(),
        }, {
          onConflict: 'user_id,habit_key',
        })
        .select()
        .single();

      if (error) throw error;
      return data;
    },
  },

  visionGoals: {
    getAll: async (): Promise<VisionGoal[]> => {
      const { data, error } = await supabase
        .from('vision_goals')
        .select('*')
        .eq('user_id', SINGLE_USER_ID)
        .order('sort_order', { ascending: true });

      if (error) throw error;
      return data || [];
    },

    add: async (
      goal: Partial<Omit<VisionGoal, 'id' | 'user_id' | 'created_at' | 'updated_at'>>
    ): Promise<VisionGoal> => {
      const { data, error } = await supabase
        .from('vision_goals')
        .insert([{ ...goal, user_id: SINGLE_USER_ID }])
        .select()
        .single();

      if (error) throw error;
      return data;
    },

    update: async (
      id: string,
      patch: Partial<Omit<VisionGoal, 'id' | 'user_id' | 'created_at'>>
    ): Promise<VisionGoal> => {
      const { data, error } = await supabase
        .from('vision_goals')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select()
        .single();

      if (error) throw error;
      return data;
    },

    delete: async (id: string): Promise<void> => {
      const { error } = await supabase
        .from('vision_goals')
        .delete()
        .eq('id', id);

      if (error) throw error;
    },

    // Re-insert a previously-deleted row keeping its original id (used by undo).
    restore: async (goal: VisionGoal): Promise<VisionGoal> => {
      const { data, error } = await supabase
        .from('vision_goals')
        .insert([
          {
            id: goal.id,
            user_id: SINGLE_USER_ID,
            kind: goal.kind,
            goal_id: goal.goal_id,
            title: goal.title,
            target: goal.target,
            note: goal.note,
            color: goal.color,
            deadline: goal.deadline,
            done: goal.done,
            sort_order: goal.sort_order,
          },
        ])
        .select()
        .single();

      if (error) throw error;
      return data;
    },

    // Wholesale replace all goals/milestones (used when restoring a version).
    // Goals are inserted before milestones so goal_id foreign keys resolve.
    replaceAll: async (goals: VisionGoal[]): Promise<void> => {
      const { error: delErr } = await supabase.from('vision_goals').delete().eq('user_id', SINGLE_USER_ID);
      if (delErr) throw delErr;

      const parents = goals.filter((g) => g.kind !== 'milestone').map(snapshotRow);
      const children = goals.filter((g) => g.kind === 'milestone').map(snapshotRow);
      if (parents.length) {
        const { error } = await supabase.from('vision_goals').insert(parents);
        if (error) throw error;
      }
      if (children.length) {
        const { error } = await supabase.from('vision_goals').insert(children);
        if (error) throw error;
      }
    },
  },

  visionSnapshots: {
    list: async (): Promise<VisionSnapshot[]> => {
      const { data, error } = await supabase
        .from('vision_snapshots')
        .select('*')
        .eq('user_id', SINGLE_USER_ID)
        .order('date', { ascending: false })
        .limit(60);

      if (error) throw error;
      return data || [];
    },

    get: async (date: string): Promise<VisionGoal[]> => {
      const { data, error } = await supabase
        .from('vision_snapshots')
        .select('data')
        .eq('user_id', SINGLE_USER_ID)
        .eq('date', date)
        .maybeSingle();

      if (error) throw error;
      return (data?.data as VisionGoal[]) || [];
    },

    // Capture today's version only if one doesn't exist yet (preserves the day's baseline).
    ensureToday: async (date: string, goals: VisionGoal[]): Promise<void> => {
      const { data, error } = await supabase
        .from('vision_snapshots')
        .select('id')
        .eq('user_id', SINGLE_USER_ID)
        .eq('date', date)
        .maybeSingle();

      if (error) throw error;
      if (!data) {
        const { error: e2 } = await supabase
          .from('vision_snapshots')
          .insert([{ user_id: SINGLE_USER_ID, date, data: goals }]);
        if (e2) throw e2;
      }
    },

    // Force today's version to the given state (used to save a checkpoint / before a restore).
    saveToday: async (date: string, goals: VisionGoal[]): Promise<void> => {
      const { error } = await supabase
        .from('vision_snapshots')
        .upsert({ user_id: SINGLE_USER_ID, date, data: goals, created_at: new Date().toISOString() }, {
          onConflict: 'user_id,date',
        });

      if (error) throw error;
    },
  },

  visionTopics: {
    getAll: async (): Promise<VisionTopic[]> => {
      const { data, error } = await supabase
        .from('vision_topics')
        .select('*')
        .eq('user_id', SINGLE_USER_ID)
        .order('sort_order', { ascending: true });

      if (error) throw error;
      return data || [];
    },

    add: async (
      topic: Partial<Omit<VisionTopic, 'id' | 'user_id' | 'created_at' | 'updated_at'>>
    ): Promise<VisionTopic> => {
      const { data, error } = await supabase
        .from('vision_topics')
        .insert([{ ...topic, user_id: SINGLE_USER_ID }])
        .select()
        .single();

      if (error) throw error;
      return data;
    },

    update: async (
      id: string,
      patch: Partial<Omit<VisionTopic, 'id' | 'user_id' | 'created_at'>>
    ): Promise<VisionTopic> => {
      const { data, error } = await supabase
        .from('vision_topics')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select()
        .single();

      if (error) throw error;
      return data;
    },

    delete: async (id: string): Promise<void> => {
      const { error } = await supabase.from('vision_topics').delete().eq('id', id);
      if (error) throw error;
    },

    restore: async (topic: VisionTopic): Promise<VisionTopic> => {
      const { data, error } = await supabase
        .from('vision_topics')
        .insert([
          {
            id: topic.id,
            user_id: SINGLE_USER_ID,
            title: topic.title,
            color: topic.color,
            emotions: topic.emotions,
            sort_order: topic.sort_order,
          },
        ])
        .select()
        .single();

      if (error) throw error;
      return data;
    },
  },

  visionSettings: {
    // Just the running timer: polled often, so it skips the rest of the row.
    getLiveTimer: async (): Promise<VisionSettings['live_timer']> => {
      const { data, error } = await supabase
        .from('vision_settings')
        .select('live_timer')
        .eq('user_id', SINGLE_USER_ID)
        .maybeSingle();

      if (error) throw error;
      return data?.live_timer ?? null;
    },

    get: async (): Promise<VisionSettings | null> => {
      const { data, error } = await supabase
        .from('vision_settings')
        .select('*')
        .eq('user_id', SINGLE_USER_ID)
        .maybeSingle();

      if (error) throw error;
      return data;
    },

    upsert: async (patch: Partial<Omit<VisionSettings, 'user_id' | 'updated_at'>>): Promise<void> => {
      const { error } = await supabase
        .from('vision_settings')
        .upsert({ user_id: SINGLE_USER_ID, ...patch, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });

      if (error) throw error;
    },
  },

  visionDocs: {
    getAll: async (): Promise<VisionDoc[]> => {
      const { data, error } = await supabase
        .from('vision_docs')
        .select('*')
        .eq('user_id', SINGLE_USER_ID)
        .order('month', { ascending: false })
        .order('sort_order', { ascending: true });

      if (error) throw error;
      return data || [];
    },

    // Fetch a single page by id — a one-row read used to paint the current week's
    // planner instantly, without waiting on the full getAll() list.
    getById: async (id: string): Promise<VisionDoc | null> => {
      const { data, error } = await supabase
        .from('vision_docs')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (error) throw error;
      return data;
    },

    add: async (
      doc: Partial<Omit<VisionDoc, 'id' | 'user_id' | 'created_at' | 'updated_at'>>
    ): Promise<VisionDoc> => {
      const { data, error } = await supabase
        .from('vision_docs')
        .insert([{ ...doc, user_id: SINGLE_USER_ID }])
        .select()
        .single();

      if (error) throw error;
      return data;
    },

    update: async (
      id: string,
      patch: Partial<Omit<VisionDoc, 'id' | 'user_id' | 'created_at'>>
    ): Promise<VisionDoc> => {
      const { data, error } = await supabase
        .from('vision_docs')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select()
        .single();

      if (error) throw error;
      return data;
    },

    // Save only if nobody changed the page since `prevUpdatedAt` (another device, the
    // coach script, the open planner editor). Returns null on a conflict: refetch, retry.
    updateIfUnchanged: async (
      id: string,
      prevUpdatedAt: string,
      patch: Partial<Omit<VisionDoc, 'id' | 'user_id' | 'created_at'>>
    ): Promise<VisionDoc | null> => {
      const { data, error } = await supabase
        .from('vision_docs')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', id)
        .eq('updated_at', prevUpdatedAt)
        .select();

      if (error) throw error;
      return data?.[0] ?? null;
    },

    delete: async (id: string): Promise<void> => {
      const { error } = await supabase.from('vision_docs').delete().eq('id', id);
      if (error) throw error;
    },

    // Re-insert a previously-deleted doc keeping its id/content (used by undo).
    restore: async (doc: VisionDoc): Promise<VisionDoc> => {
      const { data, error } = await supabase
        .from('vision_docs')
        .insert([
          {
            id: doc.id,
            user_id: SINGLE_USER_ID,
            notebook: doc.notebook,
            month: doc.month,
            title: doc.title,
            summary: doc.summary,
            content: doc.content,
            color: doc.color,
            sort_order: doc.sort_order,
          },
        ])
        .select()
        .single();

      if (error) throw error;
      return data;
    },
  },

  // Point-in-time copies of planner pages, so a bad edit can be rolled back.
  visionDocSnapshots: {
    // Newest first. Cheap: capped per doc by prune() on every add.
    list: async (docId: string): Promise<VisionDocSnapshot[]> => {
      const { data, error } = await supabase
        .from('vision_doc_snapshots')
        .select('*')
        .eq('user_id', SINGLE_USER_ID)
        .eq('doc_id', docId)
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data || [];
    },

    add: async (
      snap: Pick<VisionDocSnapshot, 'doc_id' | 'title' | 'summary' | 'content'>,
      keep = 40
    ): Promise<void> => {
      const { error } = await supabase
        .from('vision_doc_snapshots')
        .insert([{ ...snap, user_id: SINGLE_USER_ID }]);
      if (error) throw error;
      // Prune anything older than the newest `keep` for this doc.
      const { data: old } = await supabase
        .from('vision_doc_snapshots')
        .select('id')
        .eq('user_id', SINGLE_USER_ID)
        .eq('doc_id', snap.doc_id)
        .order('created_at', { ascending: false })
        .range(keep, keep + 200);
      const ids = (old || []).map((r) => r.id);
      if (ids.length) await supabase.from('vision_doc_snapshots').delete().in('id', ids);
    },
  },

  // Images embedded in planner docs live in Storage; the doc HTML keeps only the URL.
  visionImages: {
    // Upload one already-compressed image blob; returns its permanent public URL.
    upload: async (blob: Blob, contentType: string): Promise<string> => {
      const ext = IMG_EXT[contentType] || 'bin';
      const path = `${SINGLE_USER_ID}/${crypto.randomUUID()}.${ext}`;
      const { error } = await supabase.storage
        .from('vision-images')
        .upload(path, blob, { contentType, cacheControl: '31536000', upsert: false });
      if (error) throw error;
      return supabase.storage.from('vision-images').getPublicUrl(path).data.publicUrl;
    },
  },

  // The weekly scoreboard: gigs sent, networking calls, clients closed… Append-only rows,
  // shared with scripts/coach.mjs (log / progress), so app and coach read the same numbers.
  progress: {
    since: async (fromISO: string): Promise<ProgressEntry[]> => {
      const { data, error } = await supabase
        .from('progress_entries')
        .select('id,date,kind,n,note,created_at')
        .eq('user_id', SINGLE_USER_ID)
        .gte('date', fromISO)
        .order('created_at', { ascending: true });

      if (error) throw error;
      return data || [];
    },

    add: async (entry: { date: string; kind: string; n: number; note?: string }): Promise<ProgressEntry> => {
      const { data, error } = await supabase
        .from('progress_entries')
        .insert([{ ...entry, note: entry.note || '', user_id: SINGLE_USER_ID }])
        .select('id,date,kind,n,note,created_at')
        .single();

      if (error) throw error;
      return data;
    },

    getTargets: async (): Promise<ProgressTargets> => {
      const { data, error } = await supabase
        .from('vision_settings')
        .select('progress_targets')
        .eq('user_id', SINGLE_USER_ID)
        .maybeSingle();

      if (error) throw error;
      return data?.progress_targets || {};
    },
  },

  quotes: {
    getRandom: async (): Promise<string> => {
      const { data, error } = await supabase
        .from('milestone_quotes')
        .select('quote')
        .order('sort_order', { ascending: true });

      if (error) throw error;
      if (!data || data.length === 0) return 'Keep pushing forward!';

      const randomIndex = Math.floor(Math.random() * data.length);
      return data[randomIndex].quote;
    },
  },
};
