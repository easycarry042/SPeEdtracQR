import Link from 'next/link';
import { CURRENT_STOP, ChainNode, chainState } from '@/components/internal/chain-node';
import type { internalRequestDetail } from '@/lib/domain/internal-request';
import { routes } from '@/lib/routes';

type Detail = NonNullable<Awaited<ReturnType<typeof internalRequestDetail>>>;

/** The screen right after filing: one success banner, the QR, and the route. */
export function FiledConfirmation({ detail }: { detail: Detail }) {
  const firstRecipient = detail.chain.find((step) => step.order === 1)?.recipient ?? null;
  const stamped = detail.attachments.find((file) => file.label === 'QR-stamped copy') ?? null;
  const original = detail.attachments.find((file) => file.label !== 'QR-stamped copy') ?? null;
  const current = detail.chain.find((step) => step.status === 'current') ?? null;

  return (
    <div className="flex flex-col gap-5">
      <div
        className="flex items-center gap-4 rounded-[14px] border border-green bg-green-wash px-5 py-4"
        role="status"
      >
        <span
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-green text-white"
          aria-hidden="true"
        >
          <svg className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="3" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="m5 13 4 4L19 7" />
          </svg>
        </span>
        <h2 className="text-[length:var(--fs-title)] font-extrabold text-green-deep">Request filed successfully!</h2>
      </div>

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
        <section className="panel">
          <div className="ph">
            <h2>Your QR code</h2>
          </div>
          <div className="pb p-6 text-center">
            {detail.qrUrl ? (
              <div
                className="mx-auto flex h-60 w-60 max-w-full items-center justify-center rounded-[12px] border border-hairline bg-white p-3"
                role="img"
                aria-label={`QR code for tracking number ${detail.trackingNumber}`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={detail.qrUrl} alt="" className="h-full w-full object-contain" />
              </div>
            ) : null}

            <p className="mt-4">
              <span className="id-chip text-lg">{detail.trackingNumber}</span>
            </p>

            <dl className="dm-info mt-3 text-left">
              <div className="dm-info-row">
                <dt>Request</dt>
                <dd>{detail.purpose}</dd>
              </div>
              <div className="dm-info-row">
                <dt>Type</dt>
                <dd>{detail.documentType}</dd>
              </div>
              {detail.filedByOffice ? (
                <div className="dm-info-row">
                  <dt>Filed by</dt>
                  <dd>{detail.filedByOffice}</dd>
                </div>
              ) : null}
            </dl>

            <p className="mt-3 text-[length:var(--fs-small)] text-ink-soft">
              {detail.isSoftCopy
                ? `Soft copy only — nothing to print or carry. It is already with ${
                    firstRecipient ?? 'the first office'
                  }, who has been notified.`
                : 'Paste the QR sticker on the paper request — every office it reaches scans it to confirm custody.'}
            </p>

            <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
              {!detail.isSoftCopy ? (
                <a href={detail.stickerUrl} target="_blank" rel="noopener" className="cr-btn">
                  Print QR sticker
                </a>
              ) : null}
              {stamped ? (
                <a href={stamped.url} target="_blank" rel="noopener" className="cr-btn">
                  QR-stamped digital copy
                </a>
              ) : null}
              {original ? (
                <a href={original.url} target="_blank" rel="noopener" className="cr-btn">
                  Original scan
                </a>
              ) : null}
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="ph">
            <h2>Endorsement chain</h2>
            <span className="sub">{current ? `Now with ${current.office}` : null}</span>
          </div>
          <div className="pb p-5">
            <ol>
              <li className="flex gap-3">
                <ChainNode state="done" last={detail.chain.length === 0} />
                <div className="min-w-0 flex-1 pb-4">
                  <p className="font-bold text-ink">{detail.filedByOffice ?? 'Filing office'}</p>
                  <p className="text-[length:var(--fs-small)] text-ink-soft">Filed the request</p>
                </div>
              </li>
              {detail.chain.map((step, index) => {
                const isCurrent = step.status === 'current';

                return (
                  <li key={step.id} className="flex gap-3" aria-current={isCurrent ? 'step' : undefined}>
                    <ChainNode
                      state={chainState(step.status)}
                      number={index + 1}
                      last={index === detail.chain.length - 1}
                    />
                    <div className="min-w-0 flex-1 pb-4">
                      <div className={isCurrent ? CURRENT_STOP : ''}>
                        {isCurrent ? (
                          <p className="text-[length:var(--fs-caption)] font-bold uppercase tracking-wider text-status-amber">
                            Current office
                          </p>
                        ) : null}
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`font-bold ${step.status === 'pending' ? 'text-ink-soft' : 'text-ink'}`}>
                            {step.office}
                          </span>
                          <span className="stamp">{step.officeCode}</span>
                          <span className={`pill ${step.band === 'green' ? 'p-green' : 'p-amber'}`}>
                            {isCurrent && !detail.hasCustody ? 'Awaiting receipt' : step.statusLabel}
                          </span>
                        </div>
                        <p className="dir-sub mt-1">
                          {step.action}
                          {step.recipient ? ` · for ${step.recipient}` : ''}
                        </p>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>

            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <Link href={routes.requestsShow(detail.id)} className="cr-btn cr-btn-primary flex-1 justify-center">
                Open full request view
              </Link>
              <Link href={routes.requestsIndex()} className="cr-btn justify-center">
                Internal Requests
              </Link>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
