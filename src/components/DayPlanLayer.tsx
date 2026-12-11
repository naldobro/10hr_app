import { AlertTriangle, Check, Clock, Coffee, Dumbbell, UtensilsCrossed } from 'lucide-react';
import {
  DAY_PLAN,
  DAY_TARGET,
  WORK_BLOCKS,
  WorkBlock,
  coveredHours,
  expectedBy,
  fmtClock,
  fmtDuration,
  gaps,
} from '../lib/dayPlan';

// The day plan drawn onto the Track timeline: tinted bands for the work blocks, quiet
// hatched slots for gym / lunch / break, the stretches of a block that went unworked,
// and a coverage rail. BlockCards sums each block up underneath.

/** A worked stretch of the day, in fractional hours, with the colour of its mode. */
export type ColoredSpan = { from: number; to: number; color: string; live?: boolean };

/** Where "now" sits for the day on screen: the hour for today, 24 for past days, -1 for future days. */
export type PlanNow = number;

// Status colours, chosen to read on both warm paper and OLED black.
const OK = '#34d399';
const LIVE = '#fbbf24';
const MISS = '#fb7185';

const pct = (h: number) => `${(h / 24) * 100}%`;
const restIcon = (label: string) =>
  label === 'Gym' ? Dumbbell : label === 'Lunch' ? UtensilsCrossed : Coffee;

type BlockState = 'upcoming' | 'live' | 'done' | 'missed';

function blockInfo(b: WorkBlock, spans: ColoredSpan[], now: PlanNow) {
  const worked = coveredHours(spans, b.from, b.to);
  const seenTo = Math.min(Math.max(now, b.from), b.to); // the part of the block already lived
  const missed = gaps(spans, b.from, seenTo);
  const hit = worked >= b.target - 1 / 60;
  const state: BlockState = hit ? 'done' : now < b.from ? 'upcoming' : now < b.to ? 'live' : 'missed';
  return { worked, missed, state, seenTo };
}

const STATE_COLOR: Record<BlockState, string> = { upcoming: 'currentColor', live: LIVE, done: OK, missed: MISS };

/** Layers that sit behind the session bars inside the timeline. */
export function PlanBands({ spans, now, laneHeight }: { spans: ColoredSpan[]; now: PlanNow; laneHeight: number }) {
  return (
    <div className="absolute inset-0 pointer-events-none select-none" aria-hidden>
      {DAY_PLAN.map((slot) => {
        if (slot.kind === 'rest') {
          const Icon = restIcon(slot.label);
          return (
            <div
              key={slot.label}
              className="absolute top-0 bottom-0 text-stone-500 dark:text-white/40"
              style={{
                left: pct(slot.from),
                width: pct(slot.to - slot.from),
                backgroundImage:
                  'repeating-linear-gradient(135deg, rgb(120 113 108 / 0.07) 0 5px, transparent 5px 11px)',
              }}
            >
              <div className="flex items-center justify-center gap-1 pt-2 text-[9px] font-bold uppercase tracking-[0.14em]">
                <Icon className="w-3 h-3 flex-shrink-0" strokeWidth={2.5} />
                {/* a 1h slot is too narrow for a word: the icon says it */}
                {slot.to - slot.from > 1 && <span className="truncate">{slot.label}</span>}
              </div>
            </div>
          );
        }

        const { worked, missed, state } = blockInfo(slot, spans, now);
        const color = STATE_COLOR[state];
        return (
          <div
            key={slot.label}
            className="absolute top-0 bottom-0 border-x border-stone-400/25 dark:border-white/[0.09] bg-stone-900/[0.03] dark:bg-white/[0.035]"
            style={{ left: pct(slot.from), width: pct(slot.to - slot.from) }}
          >
            {/* header lane: block name and hours against its target */}
            <div
              className="absolute inset-x-0 top-0 px-2 flex items-center justify-between gap-1 border-b border-dashed border-stone-400/30 dark:border-white/10"
              style={{ height: laneHeight }}
            >
              <span className="text-[10px] font-extrabold uppercase tracking-[0.14em] ink-text whitespace-nowrap">
                {slot.label}
              </span>
              <span
                className="text-[10px] font-bold tabular-nums whitespace-nowrap ink-text-muted"
                style={state === 'upcoming' ? undefined : { color }}
              >
                {worked.toFixed(1)}/{slot.target}h
              </span>
            </div>

            {/* the stretches of this block that went unworked */}
            {missed.map((g) => (
              <div
                key={g.from}
                className="absolute bottom-0 border-x border-rose-400/30"
                style={{
                  top: laneHeight,
                  left: `${((g.from - slot.from) / (slot.to - slot.from)) * 100}%`,
                  width: `${((g.to - g.from) / (slot.to - slot.from)) * 100}%`,
                  backgroundColor: 'rgb(251 113 133 / 0.06)',
                  backgroundImage:
                    'repeating-linear-gradient(135deg, rgb(251 113 133 / 0.16) 0 4px, transparent 4px 10px)',
                }}
              />
            ))}
          </div>
        );
      })}

      {/* coverage rail along the bottom: what each block got, in the colour of the work */}
      {WORK_BLOCKS.map((b) => {
        const { missed } = blockInfo(b, spans, now);
        return (
          <div
            key={b.block}
            className="absolute bottom-1 h-1.5 rounded-full bg-stone-400/20 dark:bg-white/10 overflow-hidden"
            style={{ left: pct(b.from), width: pct(b.to - b.from) }}
          >
            {missed.map((g) => (
              <span
                key={`m${g.from}`}
                className="absolute inset-y-0"
                style={{
                  left: `${((g.from - b.from) / (b.to - b.from)) * 100}%`,
                  width: `${((g.to - g.from) / (b.to - b.from)) * 100}%`,
                  backgroundColor: MISS,
                  opacity: 0.55,
                }}
              />
            ))}
            {spans.map((s, i) => {
              const from = Math.max(s.from, b.from);
              const to = Math.min(s.to, b.to);
              if (to <= from) return null;
              return (
                <span
                  key={i}
                  className={`absolute inset-y-0 ${s.live ? 'animate-pulse' : ''}`}
                  style={{
                    left: `${((from - b.from) / (b.to - b.from)) * 100}%`,
                    width: `${((to - from) / (b.to - b.from)) * 100}%`,
                    backgroundColor: s.color,
                    boxShadow: `0 0 8px ${s.color}`,
                  }}
                />
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

/** The three block cards and the pace line, under the timeline. */
export function BlockCards({ spans, now, isToday }: { spans: ColoredSpan[]; now: PlanNow; isToday: boolean }) {
  const total = spans.reduce((n, s) => n + (s.to - s.from), 0);
  const inBlocks = WORK_BLOCKS.reduce((n, b) => n + coveredHours(spans, b.from, b.to), 0);
  const outside = Math.max(0, total - inBlocks);
  const isFuture = now < 0;

  // Pace against the plan, only meaningful for today.
  const expected = expectedBy(now);
  const diff = total - expected;
  const pace = !isToday
    ? null
    : expected === 0 && total === 0
      ? { text: `Block 1 starts at ${fmtClock(WORK_BLOCKS[0].from, true)}`, color: undefined }
      : diff >= 0.25
        ? { text: `${fmtDuration(diff)} ahead of pace`, color: OK }
        : diff > -0.25
          ? { text: 'On pace', color: OK }
          : { text: `${fmtDuration(-diff)} behind pace`, color: MISS };

  return (
    <div className="mt-8">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex items-baseline gap-2">
          <h4 className="text-sm font-bold ink-text">Day plan</h4>
          <span className="text-[11px] ink-text-muted">
            Gym {fmtClock(6.5)}–{fmtClock(8, true)} · 4h · 3h · 3h
          </span>
        </div>
        <div className="flex items-center gap-2 text-[11px] font-semibold">
          {outside >= 1 / 60 && (
            <span className="px-2 py-1 rounded-full paper-border ink-text-muted">
              +{fmtDuration(outside)} outside blocks
            </span>
          )}
          {pace && (
            <span
              className="px-2.5 py-1 rounded-full border"
              style={
                pace.color
                  ? { color: pace.color, borderColor: `${pace.color}66`, backgroundColor: `${pace.color}14` }
                  : undefined
              }
            >
              {pace.text}
            </span>
          )}
          {!isToday && !isFuture && (
            <span className="px-2.5 py-1 rounded-full paper-border ink-text">
              {total.toFixed(1)} / {DAY_TARGET}h
            </span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-3">
        {WORK_BLOCKS.map((b) => (
          <BlockCard key={b.block} block={b} spans={spans} now={now} />
        ))}
      </div>
    </div>
  );
}

function BlockCard({ block: b, spans, now }: { block: WorkBlock; spans: ColoredSpan[]; now: PlanNow }) {
  const { worked, missed, state, seenTo } = blockInfo(b, spans, now);
  const color = STATE_COLOR[state];
  const fill = Math.min(1, worked / b.target);
  const short = Math.max(0, b.target - worked);
  const leftInBlock = Math.max(0, b.to - Math.max(now, b.from));
  // Only gaps worth naming (10 min or more).
  const bigGaps = missed.filter((g) => g.to - g.from >= 10 / 60);

  const pill = {
    upcoming: { text: `Starts ${fmtClock(b.from, true)}`, Icon: Clock },
    live: { text: 'Live now', Icon: Clock },
    done: { text: 'Done', Icon: Check },
    missed: { text: `Short ${fmtDuration(short)}`, Icon: AlertTriangle },
  }[state];

  const footer =
    state === 'done'
      ? `${fmtDuration(worked)} in the block. Target hit.`
      : state === 'live'
        ? leftInBlock + 0.25 >= short
          ? `${fmtDuration(short)} to go · ${fmtDuration(leftInBlock)} left in the block`
          : `${fmtDuration(leftInBlock)} left, can't reach ${b.target}h now. Get the most of it.`
        : state === 'missed'
          ? `${fmtDuration(worked)} of ${b.target}h worked`
          : b.note
            ? `${b.target}h target · ${b.note}`
            : `${b.target}h target`;

  return (
    <div
      className={`relative rounded-xl p-3 sm:p-3.5 paper-border overflow-hidden transition ${
        state === 'live' ? 'dyn-glow' : ''
      }`}
      style={state === 'upcoming' ? undefined : { boxShadow: `inset 0 1px 0 ${color}33` }}
    >
      {/* a soft wash of the state colour from the top edge */}
      {state !== 'upcoming' && (
        <div
          className="absolute inset-x-0 top-0 h-16 pointer-events-none"
          style={{ background: `linear-gradient(to bottom, ${color}1f, transparent)` }}
        />
      )}

      <div className="relative flex items-start justify-between gap-2">
        <div>
          <div className="text-[10px] font-extrabold uppercase tracking-[0.16em] ink-text">{b.label}</div>
          <div className="text-[11px] ink-text-muted tabular-nums">
            {fmtClock(b.from)}–{fmtClock(b.to, true)}
          </div>
        </div>
        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
            state === 'upcoming' ? 'ink-text-muted border-stone-400/30 dark:border-white/15' : ''
          }`}
          style={state === 'upcoming' ? undefined : { color, borderColor: `${color}66`, backgroundColor: `${color}14` }}
        >
          {state === 'live' && <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ backgroundColor: color }} />}
          {state !== 'live' && <pill.Icon className="w-3 h-3" strokeWidth={2.75} />}
          {pill.text}
        </span>
      </div>

      <div className="relative mt-2.5 flex items-baseline gap-1 tabular-nums">
        <span className="text-2xl font-extrabold ink-text leading-none">{worked.toFixed(1)}</span>
        <span className="text-sm font-semibold ink-text-muted">/ {b.target}h</span>
      </div>

      {/* the block, minute by minute: worked (mode colour), unworked (rose), still ahead (dashed) */}
      <div className="relative mt-2.5 h-2.5 rounded-full bg-stone-400/15 dark:bg-white/[0.07] overflow-hidden">
        {seenTo < b.to && (
          <span
            className="absolute inset-y-0 right-0"
            style={{
              left: `${((seenTo - b.from) / (b.to - b.from)) * 100}%`,
              backgroundImage:
                'repeating-linear-gradient(90deg, rgb(168 162 158 / 0.35) 0 3px, transparent 3px 7px)',
            }}
          />
        )}
        {missed.map((g) => (
          <span
            key={g.from}
            className="absolute inset-y-0"
            style={{
              left: `${((g.from - b.from) / (b.to - b.from)) * 100}%`,
              width: `${((g.to - g.from) / (b.to - b.from)) * 100}%`,
              backgroundColor: MISS,
              opacity: 0.5,
            }}
          />
        ))}
        {spans.map((s, i) => {
          const from = Math.max(s.from, b.from);
          const to = Math.min(s.to, b.to);
          if (to <= from) return null;
          return (
            <span
              key={i}
              className={`absolute inset-y-0 ${s.live ? 'animate-pulse' : ''}`}
              style={{
                left: `${((from - b.from) / (b.to - b.from)) * 100}%`,
                width: `${((to - from) / (b.to - b.from)) * 100}%`,
                backgroundColor: s.color,
                boxShadow: `0 0 10px ${s.color}`,
              }}
            />
          );
        })}
      </div>

      {/* hours against target */}
      <div className="relative mt-1.5 h-1 rounded-full bg-stone-400/15 dark:bg-white/[0.07] overflow-hidden">
        <span
          className="absolute inset-y-0 left-0 rounded-full transition-all duration-700"
          style={{ width: `${fill * 100}%`, backgroundColor: state === 'upcoming' ? 'transparent' : color }}
        />
      </div>

      <p className="relative mt-2 text-[11px] font-medium ink-text-muted">{footer}</p>

      {bigGaps.length > 0 && (
        <div className="relative mt-2 flex flex-wrap gap-1">
          <span className="text-[10px] font-bold uppercase tracking-wider mr-0.5 self-center" style={{ color: MISS }}>
            Not covered
          </span>
          {bigGaps.slice(0, 3).map((g) => (
            <span
              key={g.from}
              className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold tabular-nums"
              style={{ color: MISS, backgroundColor: `${MISS}17` }}
            >
              {fmtClock(g.from)}–{fmtClock(g.to)}
            </span>
          ))}
          {bigGaps.length > 3 && (
            <span className="px-1.5 py-0.5 text-[10px] font-semibold ink-text-muted">+{bigGaps.length - 3} more</span>
          )}
        </div>
      )}
    </div>
  );
}
