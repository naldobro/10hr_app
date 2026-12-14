/*
  # Progress entries — the weekly scoreboard

  One row per thing done toward the goals: a gig sent, a networking call, a client
  closed… The Track tab's scoreboard sums these for today / this week / this month
  and has +1 / −1 buttons; `scripts/coach.mjs log <kind> [n] [note]` appends here
  too, so the app and the coach always read the same numbers.

  `n` may be negative (a correction). Append-only by design: no read-modify-write
  races between devices or between the app and the coach script.

  Targets live in their own column, vision_settings.progress_targets, so the
  app's strategist writes and the coach's target writes never clobber each other:
    { "week": { "gig_per_day": 6, "networking": 8, "client": 2 }, "month": { "networking": 12 } }

  ## How to apply
  Run this SQL in the Supabase Dashboard → SQL Editor.
*/

CREATE TABLE IF NOT EXISTS progress_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL DEFAULT 'single-user',
  date date NOT NULL,                 -- local YYYY-MM-DD
  kind text NOT NULL,                 -- gig | networking | call | client | batch | trial | test
  n integer NOT NULL DEFAULT 1,
  note text NOT NULL DEFAULT '',
  created_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS progress_entries_user_date_idx
  ON progress_entries(user_id, date);

ALTER TABLE progress_entries DISABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'progress_entries'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.progress_entries;
  END IF;
END $$;

ALTER TABLE vision_settings ADD COLUMN IF NOT EXISTS progress_targets jsonb NOT NULL DEFAULT '{}'::jsonb;
