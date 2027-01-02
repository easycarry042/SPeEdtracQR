/**
 * One stop on a request's endorsement chain: its marker and the connector down
 * to the next stop. Shared by the confirmation screen and the request view so
 * the two read the same. The connector turns green only below a stop that is
 * finished, so the green run ends exactly at the office holding the request.
 */
export type ChainState = 'done' | 'passed' | 'current' | 'halted' | 'pending' | 'open';

const NODE: Record<ChainState, string> = {
  done: 'bg-green text-white',
  passed: 'bg-green text-white',
  current: 'bg-brass text-white ring-4 ring-status-amber-wash outline outline-2 outline-brass',
  halted: 'bg-status-red text-white',
  pending: 'border-2 border-hairline-strong bg-white text-ink-soft',
  open: 'border-2 border-dashed border-hairline-strong bg-white text-ink-soft',
};

export function ChainNode({ state, number, last }: { state: ChainState; number?: number; last: boolean }) {
  const mark = state === 'done' ? '✓' : state === 'passed' ? '→' : state === 'halted' ? '✕' : state === 'open' ? '?' : number;

  return (
    <div className="flex w-8 shrink-0 flex-col items-center" aria-hidden="true">
      <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold ${NODE[state]}`}>
        {mark}
      </span>
      {last ? null : (
        <span className={`w-1 flex-1 ${state === 'done' || state === 'passed' ? 'bg-green' : 'bg-hairline-strong'}`} />
      )}
    </div>
  );
}

export function chainState(status: string): ChainState {
  switch (status) {
    case 'approved':
      return 'done';
    case 'forwarded':
      return 'passed';
    case 'current':
      return 'current';
    case 'denied':
    case 'returned':
      return 'halted';
    default:
      return 'pending';
  }
}

/** The box around the office that has the request now. */
export const CURRENT_STOP = 'rounded-[12px] border-2 border-brass bg-status-amber-wash px-3 py-2';
