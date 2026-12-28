'use client';

import { useEffect, useState } from 'react';
import { routes } from '@/lib/routes';

/**
 * A sidebar count. Rendered fresh with every page and after every action, and
 * kept current in between by a poll of `nav.badges`, so work a colleague assigns
 * or takes back shows without a reload.
 *
 * The number is work waiting, not things unseen: it falls when the work is
 * picked up, not when the page is opened.
 */
type BadgeName = 'home' | 'internal' | 'resources';
type Counts = Partial<Record<BadgeName, number>>;

const POLL_MS = 20_000;

/** One poll shared by every badge on the page; none while the tab is hidden. */
const listeners = new Set<(counts: Counts) => void>();
let timer: ReturnType<typeof setInterval> | undefined;

async function poll(): Promise<void> {
  if (document.hidden) {
    return;
  }

  try {
    const response = await fetch(routes.navBadges(), { headers: { Accept: 'application/json' } });

    if (response.ok) {
      const counts = (await response.json()) as Counts;
      listeners.forEach((listener) => listener(counts));
    }
  } catch {
    // Offline or mid-deploy; the next tick tries again.
  }
}

const pollNow = (): void => void poll();

function subscribe(listener: (counts: Counts) => void): () => void {
  if (listeners.size === 0) {
    timer = setInterval(pollNow, POLL_MS);
    // Coming back to the tab catches up at once.
    document.addEventListener('visibilitychange', pollNow);
  }

  listeners.add(listener);

  return () => {
    listeners.delete(listener);

    if (listeners.size === 0) {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', pollNow);
    }
  };
}

export function NavBadge({
  name,
  initial,
  what,
  className = 'sb-badge',
}: {
  name: BadgeName;
  initial: number;
  what: string;
  className?: string;
}) {
  const [count, setCount] = useState(initial);

  // A soft navigation re-renders the sidebar with fresh counts; adopt them so
  // the poll's stale value does not win over a just-rendered one.
  useEffect(() => setCount(initial), [initial]);

  useEffect(() => subscribe((counts) => setCount(counts[name] ?? 0)), [name]);

  if (count <= 0) {
    return null;
  }

  return (
    <>
      <span className={className} aria-live="polite">
        {count > 99 ? '99+' : count}
      </span>
      <span className="sr-only">{` (${count} ${what})`}</span>
    </>
  );
}
