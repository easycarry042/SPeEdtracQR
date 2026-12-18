import {
  HEAD_TITLE,
  RECOMMENDATION_LABEL,
  type Recommendation,
  type ReviewLevelView,
} from '@/lib/domain/office-review-kinds';

/**
 * One office's review levels on one hop: who signed, what they recommended,
 * whose turn it is, and which levels the Head decided past.
 *
 * No hooks, so the endorsement chain (server-rendered) and the request panels
 * (client) draw the same ladder. `headRow` closes it with the Head's decision,
 * for a hop still open.
 */
export function ReviewLadder({
  levels,
  headRow = false,
  compact = false,
}: {
  levels: ReviewLevelView[];
  headRow?: boolean;
  compact?: boolean;
}) {
  if (levels.length === 0) {
    return null;
  }

  return (
    <ol className={`space-y-2 ${compact ? '' : 'rounded-[10px] border border-hairline bg-[#f8faf9] p-3'}`}>
      {levels.map((level) => (
        <li key={level.key} className="flex gap-2.5">
          <LevelDot level={level} />
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-1.5 text-sm">
              <span className="font-semibold text-ink">{level.title}</span>
              <span className="text-ink-soft">· Level {level.level}</span>
              <StateBadge level={level} />
            </p>

            <p className="text-sm text-ink-soft">{lineFor(level)}</p>

            {level.remarks ? (
              <p className="mt-1 rounded-[8px] bg-white px-2.5 py-1.5 text-sm italic text-ink ring-1 ring-hairline">
                “{level.remarks}”
              </p>
            ) : null}

            {level.signatureUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={level.signatureUrl}
                alt={`e-signature of ${level.reviewer ?? level.title}`}
                className="mt-1.5 h-10 rounded-[6px] border border-hairline bg-white px-2 py-1"
              />
            ) : null}
          </div>
        </li>
      ))}

      {headRow ? (
        <li className="flex gap-2.5">
          <span
            className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#eef2ef] text-[11px] font-bold text-ink-soft ring-1 ring-hairline-strong"
            aria-hidden="true"
          >
            ★
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink">{HEAD_TITLE}</p>
            <p className="text-sm text-ink-soft">
              Decides — approve, return or deny. May decide without waiting for the levels above.
            </p>
          </div>
        </li>
      ) : null}
    </ol>
  );
}

function LevelDot({ level }: { level: ReviewLevelView }) {
  const base =
    'mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold';

  switch (level.state) {
    case 'signed':
      return (
        <span className={`${base} bg-green text-white`} aria-hidden="true">
          ✓
        </span>
      );
    case 'bypassed':
      return (
        <span className={`${base} bg-[#eef2ef] text-ink-soft ring-1 ring-hairline-strong`} aria-hidden="true">
          ↷
        </span>
      );
    case 'vacant':
      return (
        <span className={`${base} border border-dashed border-hairline-strong bg-white text-ink-soft`} aria-hidden="true">
          –
        </span>
      );
    default:
      return level.isCurrent ? (
        <span className={`${base} bg-brass text-white ring-4 ring-status-amber-wash`} aria-hidden="true">
          {level.level}
        </span>
      ) : (
        <span className={`${base} bg-[#eef2ef] text-ink-soft ring-1 ring-hairline-strong`} aria-hidden="true">
          {level.level}
        </span>
      );
  }
}

function recommendationPill(recommendation: Recommendation): string {
  return recommendation === 'approve' ? 'p-green' : recommendation === 'deny' ? 'p-red' : 'p-orange';
}

function StateBadge({ level }: { level: ReviewLevelView }) {
  const pill = 'pill px-2 py-0.5 text-[length:var(--fs-caption)]';

  if (level.state === 'signed' && level.recommendation) {
    return (
      <span className={`${pill} ${recommendationPill(level.recommendation)}`}>
        {RECOMMENDATION_LABEL[level.recommendation]}
      </span>
    );
  }

  if (level.state === 'bypassed') {
    return <span className={`${pill} p-muted`}>Bypassed</span>;
  }

  if (level.state === 'vacant') {
    return <span className={`${pill} p-muted`}>Passed over</span>;
  }

  if (level.state === 'waiting') {
    return level.isCurrent ? (
      <span className={`${pill} p-amber`}>Reviewing now</span>
    ) : (
      <span className={`${pill} p-muted`}>Waiting</span>
    );
  }

  return null;
}

function lineFor(level: ReviewLevelView): string {
  switch (level.state) {
    case 'signed':
      return `Signed by ${level.reviewer ?? '—'}${level.actedAt ? ` · ${level.actedAt}` : ''}`;
    case 'bypassed':
      return `The Head${level.reviewer ? ` (${level.reviewer})` : ''} decided without waiting for this level${
        level.actedAt ? ` · ${level.actedAt}` : ''
      }`;
    case 'vacant':
      return 'Nobody holds this rank, so the request does not wait for it.';
    default:
      return level.holders.length > 0
        ? `${level.isCurrent ? 'For' : 'Then'} ${level.holders.join(', ')}`
        : '';
  }
}
