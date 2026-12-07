import { useEffect, useState } from 'react';
import { MessageCircle, ChevronDown, ChevronUp, Sunrise, Sun, Sunset, Moon } from 'lucide-react';
import { db } from '../lib/database';
import type { CoachMessage } from '../types';

const LS_KEY = 'coach_messages';

const SLOT_META: Record<string, { label: string; Icon: typeof Sun }> = {
  morning: { label: 'Morning plan', Icon: Sunrise },
  block1: { label: 'Block 1 check', Icon: Sun },
  block2: { label: 'Block 2 check', Icon: Sunset },
  midday: { label: 'Midday check', Icon: Sun },
  evening: { label: 'Evening push', Icon: Sunset },
  night: { label: 'Night review', Icon: Moon },
};

function ago(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d}d ago`;
}

function readCache(): CoachMessage[] {
  try {
    const v = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

// The Coach card: shows the latest message from the scheduled Claude check-ins
// (written to vision_settings.coach by scripts/coach.mjs), with a short history.
// Seeds from localStorage for an instant paint, refetches on focus + every 5 min.
export default function CoachCard() {
  const [messages, setMessages] = useState<CoachMessage[]>(readCache);
  const [showHistory, setShowHistory] = useState(false);
  const [, tick] = useState(0);

  useEffect(() => {
    const load = () =>
      db.visionSettings
        .get()
        .then((s) => {
          if (Array.isArray(s?.coach)) {
            setMessages(s!.coach);
            localStorage.setItem(LS_KEY, JSON.stringify(s!.coach.slice(-20)));
          }
        })
        .catch(() => {});
    load();
    const id = setInterval(() => {
      load();
      tick((n) => n + 1);
    }, 5 * 60 * 1000);
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(id);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  if (messages.length === 0) return null;

  const latest = messages[messages.length - 1];
  const earlier = messages.slice(-6, -1).reverse();
  const meta = SLOT_META[latest.slot] || { label: 'Coach', Icon: MessageCircle };
  const { Icon } = meta;

  return (
    <div className="paper-card paper-border paper-shadow rounded-2xl overflow-hidden">
      <div className="px-4 sm:px-5 pt-4 pb-3">
        <div className="flex items-center gap-2 mb-2">
          <div className="w-7 h-7 rounded-full flex items-center justify-center bg-amber-500/15 dark:bg-white/10">
            <Icon className="w-4 h-4 text-amber-600 dark:text-white" />
          </div>
          <span className="text-xs font-semibold uppercase tracking-wider ink-text-muted">Coach · {meta.label}</span>
          <span className="ml-auto text-xs ink-text-muted">{ago(latest.at)}</span>
        </div>
        <p className="ink-text text-[15px] sm:text-base leading-relaxed whitespace-pre-line">{latest.text}</p>
      </div>

      {earlier.length > 0 && (
        <>
          <button
            onClick={() => setShowHistory((v) => !v)}
            className="w-full flex items-center justify-center gap-1 py-1.5 text-xs ink-text-muted hover:ink-text border-t border-black/5 dark:border-white/[0.13] transition-colors"
          >
            {showHistory ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            {showHistory ? 'Hide earlier' : 'Earlier check-ins'}
          </button>
          {showHistory && (
            <div className="px-4 sm:px-5 pb-4 space-y-3">
              {earlier.map((m) => (
                <div key={m.id} className="text-sm">
                  <div className="text-[11px] uppercase tracking-wider ink-text-muted mb-0.5">
                    {(SLOT_META[m.slot]?.label || m.slot)} · {ago(m.at)}
                  </div>
                  <p className="ink-text opacity-80 whitespace-pre-line leading-relaxed">{m.text}</p>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
