/*
  # Vision settings — Coach messages

  Backs the Coach card on the Track tab. Scheduled Claude check-ins
  (scripts/coach.mjs post <slot>) append short messages here; the app shows the
  latest one plus a short history. Kept as a capped (last 60) JSONB array:

    [ { "id": "...", "at": "2026-12-03T05:00:00Z", "slot": "morning", "text": "..." } ]

  Also:
  - live_timer:   { "start": <ms epoch>, "mode": "work" } while the Track timer runs,
                  null otherwise. Lets the local nudger stay quiet while you work.
  - coach_nudges: { "date": "2026-12-03", "lines": ["...", ...] } — the day's
                  spoken nudge lines, written by the 6:30am check-in.

  ## How to apply
  Run this SQL in the Supabase Dashboard → SQL Editor.
*/

ALTER TABLE vision_settings ADD COLUMN IF NOT EXISTS coach jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE vision_settings ADD COLUMN IF NOT EXISTS live_timer jsonb;
ALTER TABLE vision_settings ADD COLUMN IF NOT EXISTS coach_nudges jsonb NOT NULL DEFAULT '{}'::jsonb;
