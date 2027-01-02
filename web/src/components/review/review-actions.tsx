'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { ReviewRow } from '@/lib/domain/request-review';
import { BLOCKED_BY } from '@/lib/domain/document';
import { DocumentStatus, FINISHABLE } from '@/lib/domain/document-status';
import {
  type ActionResult,
  acceptAssignment,
  advanceDocument,
  approveClearanceDocument,
  assignDocument,
  claimDocument,
  declineAssignment,
  denyDocument,
  holdDocument,
  releaseToPoolDocument,
  requestRevision,
  returnToStaffDocument,
  revertDocument,
  setDocumentStatus,
  submitForClearanceDocument,
  unholdDocument,
} from '@/app/actions/document';
import { NotifyButton } from './notify-dialog';
import { useConfirm, type ConfirmOptions } from '@/components/confirm-dialog';
import { CalendarPickerField } from '@/components/calendar-picker-field';

export type ReviewMode = 'supervisor' | 'staff' | 'oversight';

type Dialog =
  | 'advance'
  | 'clearance'
  | 'approve_clearance'
  | 'return_staff'
  | 'revert'
  | 'return'
  | 'hold'
  | 'deny'
  | 'decline'
  | 'revision'
  | 'release_pool'
  | null;

export function ReviewActions({
  row,
  mode,
  assignableStaff,
  onDone,
}: {
  row: ReviewRow;
  mode: ReviewMode;
  assignableStaff: Array<{ id: number; name: string; is_available?: boolean }>;
  onDone: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [reassignOpen, setReassignOpen] = useState(false);

  // Unassigned: start on the type's first usual handler (CTCAO's assignment
  // table) if they can be picked here; the supervisor confirms with Approve/Assign.
  const suggested = row.usualHandlers.find((handler) =>
    assignableStaff.some((staff) => staff.id === handler.id),
  );
  const [assignee, setAssignee] = useState<string>(
    row.assignedTo ? '' : String(suggested?.id ?? ''),
  );

  const confirm = useConfirm();
  const nameOf = (staffId: number): string =>
    assignableStaff.find((staff) => staff.id === staffId)?.name ?? 'this staff member';

  /** One-click actions ask first (`ask`); the ones with their own dialog do not. */
  const run = async (
    action: () => Promise<ActionResult>,
    closeOnSuccess = true,
    ask?: ConfirmOptions,
  ): Promise<void> => {
    if (ask && !(await confirm(ask))) {
      return;
    }

    setErrors([]);

    startTransition(async () => {
      const result = await action();

      if (result.ok) {
        setDialog(null);
        setReassignOpen(false);
        router.refresh();

        if (closeOnSuccess) {
          onDone();
        }

        return;
      }

      setErrors(result.errors?.length ? result.errors : [result.message]);
    });
  };

  const isTerminal = (
    [DocumentStatus.Completed, DocumentStatus.Denied, DocumentStatus.Withdrawn] as string[]
  ).includes(row.status);

  return (
    <div className="dm-foot">
      {/* Stage-gate / concurrency failures surface here, inline. */}
      {errors.length > 0 ? (
        <ul className="gate-errors" role="alert">
          {errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      ) : null}

      {/* ── Supervisor: assign / reassign / approval / deny ────────────── */}
      {mode === 'supervisor' && !isTerminal ? (
        row.status === DocumentStatus.InReview ? (
          <section className="dm-panel-strong space-y-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="pill p-brass text-sm">Pending Approval</span>
                <h4 className="font-bold text-green-deep text-base">Supervisor Approval</h4>
              </div>
              <p className="text-sm text-ink-soft mt-1">
                Submitted by <strong>{row.assignedStaff || 'Staff handler'}</strong>. Review verified requirements and reservation details above, then approve or deny this request.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[var(--cr-border-subtle,#e2e8f0)]">
              <button
                type="button"
                className="cr-btn cr-btn-primary text-base"
                disabled={pending}
                onClick={() => setDialog('approve_clearance')}
              >
                Approve
              </button>
              <button
                type="button"
                className="cr-btn cr-btn-danger text-base"
                disabled={pending}
                onClick={() => setDialog('deny')}
              >
                Deny
              </button>
            </div>
          </section>
        ) : !row.assignedTo ? (
          <section className="dm-panel-strong">
            <label
              className="block text-[length:var(--fs-small)] font-bold text-green-deep"
              htmlFor={`assign-${row.id}`}
            >
              Assign to Staff <span className="text-status-red">*</span>
            </label>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <select
                id={`assign-${row.id}`}
                className="st-filter-field min-w-0 flex-1"
                value={assignee}
                onChange={(event) => setAssignee(event.target.value)}
              >
                <option value="">Select a staff member…</option>
                {assignableStaff.map((staff) => (
                  <option key={staff.id} value={staff.id}>
                    {staff.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="cr-btn cr-btn-danger"
                disabled={pending}
                onClick={() => setDialog('deny')}
              >
                Deny
              </button>
              <button
                type="button"
                className="cr-btn cr-btn-primary"
                disabled={pending || assignee === ''}
                onClick={() =>
                  void run(() => assignDocument(row.id, Number(assignee)), true, {
                    title: `Approve and assign to ${nameOf(Number(assignee))}?`,
                    message: 'They are notified and must accept it before work starts.',
                    confirmLabel: 'Approve & Assign',
                  })
                }
              >
                {pending ? 'Approving…' : 'Approve & Assign'}
              </button>
            </div>
            {row.usualHandlers.length > 0 ? (
              <p className="mt-2 text-[length:var(--fs-caption)] text-ink-soft">
                Usually handled by {row.usualHandlers.map((handler) => handler.name).join(' or ')}.
              </p>
            ) : null}
            <p className="mt-1 text-[length:var(--fs-caption)] text-ink-soft">
              Approving assigns the request to the selected staff member. They must{' '}
              <strong className="text-ink">accept it on their Requests page</strong> before work
              begins.
            </p>
          </section>
        ) : (
          <section className="dm-panel-strong text-[length:var(--fs-small)] text-ink">
            {row.overSla ? (
              <div className="mb-3 rounded-lg border border-red-300 bg-red-50 p-2.5 text-sm text-red-900">
                <div className="flex items-center gap-1.5 font-bold text-red-800">
                  <svg className="h-4 w-4 shrink-0 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  SLA Threshold Breached (+{row.overSla} overdue)
                </div>
                <p className="mt-1 text-red-850">
                  This request has exceeded its stage budget. As supervisor, you can reassign it to an available staff member to keep processing on schedule.
                </p>
              </div>
            ) : null}
            <p>
              Being handled by{' '}
              <strong className="text-green-deep">{row.assignedStaff || 'a staff member'}</strong>.
              You can adjust the claiming date, reassign if delayed or absent, and answer the citizen from here; the processing stages are
              theirs to advance.
            </p>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              {!reassignOpen ? (
                <>
                  <button
                    type="button"
                    onClick={() => setReassignOpen(true)}
                    className="cr-btn cr-btn-sm"
                  >
                    Reassign…
                  </button>
                  <button
                    type="button"
                    className="cr-btn cr-btn-danger cr-btn-sm"
                    disabled={pending}
                    onClick={() => setDialog('deny')}
                  >
                    Deny
                  </button>
                </>
              ) : (
                <div className="w-full">
                  <label
                    htmlFor={`reassign-${row.id}`}
                    className="block font-bold text-green-deep"
                  >
                    Reassign to
                  </label>
                  {/* Two-click quick reassign to available colleagues */}
                  {assignableStaff.filter((m) => m.id !== row.assignedTo && m.is_available !== false).length > 0 ? (
                    <div className="mt-2 mb-1 flex flex-wrap items-center gap-1.5">
                      <span className="text-sm text-ink-soft">Quick reassign:</span>
                      {assignableStaff
                        .filter((m) => m.id !== row.assignedTo && m.is_available !== false)
                        .slice(0, 5)
                        .map((colleague) => (
                          <button
                            key={colleague.id}
                            type="button"
                            disabled={pending}
                            onClick={() =>
                            void run(() => assignDocument(row.id, colleague.id), false, {
                              title: `Reassign to ${colleague.name}?`,
                              message: 'It moves to their queue and they are notified.',
                              confirmLabel: 'Reassign',
                            })
                          }
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-3 py-1 text-sm font-semibold text-emerald-800 hover:bg-emerald-100 transition-colors"
                            title={`Click to reassign to ${colleague.name} (On Duty)`}
                          >
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                            {colleague.name}
                          </button>
                        ))}
                    </div>
                  ) : null}
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <select
                      id={`reassign-${row.id}`}
                      value={assignee}
                      onChange={(event) => setAssignee(event.target.value)}
                      className="st-filter-field min-w-0 flex-1"
                    >
                      <option value="">Select a staff member…</option>
                      {assignableStaff
                        .filter((m) => m.id !== row.assignedTo)
                        .map((staff) => (
                          <option key={staff.id} value={staff.id}>
                            {staff.name} {staff.is_available === false ? '(On Leave)' : '(On Duty)'}
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        setReassignOpen(false);
                        setAssignee('');
                      }}
                      className="cr-btn"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={!assignee || pending}
                      onClick={() =>
                      void run(() => assignDocument(row.id, Number(assignee)), false, {
                        title: `Reassign to ${nameOf(Number(assignee))}?`,
                        message: 'It moves to their queue and they are notified.',
                        confirmLabel: 'Reassign',
                      })
                    }
                      className="cr-btn cr-btn-primary disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Reassign
                    </button>
                  </div>
                  <p className="mt-2 text-[length:var(--fs-caption)] text-ink-soft">
                    The stage stays where it is; the new staff member accepts it on their Requests
                    page before carrying on.
                  </p>
                </div>
              )}
            </div>
          </section>
        )
      ) : null}

      {/* ── Staff pool claim: unassigned request in department pool ────────── */}
      {mode === 'staff' && !row.assignedTo && !isTerminal ? (
        <section className="dm-panel-strong space-y-2 text-[length:var(--fs-small)] text-ink">
          <p className="font-bold text-green-deep">Open Request (Department Pool)</p>
          <p>
            This request has not been assigned to anyone yet. Claiming it will lock the record to your account and move it to Ongoing so you can start processing immediately.
          </p>
          <div className="gate-actions pt-1">
            <button
              type="button"
              className="cr-btn cr-btn-primary"
              disabled={pending}
              onClick={() =>
                void run(() => claimDocument(row.id), false, {
                  title: 'Claim this request?',
                  message: 'It becomes yours and moves to Ongoing.',
                  confirmLabel: 'Claim',
                })
              }
            >
              {pending ? 'Claiming…' : 'Claim / Start Processing'}
            </button>
          </div>
        </section>
      ) : null}

      {/* ── Staff triage: this assignment is awaiting a decision ────────── */}
      {mode === 'staff' && row.needsTriage && row.isMine ? (
        <section className="dm-panel-strong space-y-2 text-[length:var(--fs-small)] text-ink">
          <p className="font-bold text-green-deep">Review this assignment before deciding.</p>
          <p>
            Check the citizen details and requirements above, then choose <strong>Accept</strong> to
            start work, <strong>Decline</strong> to send it back to the supervisor, or{' '}
            <strong>Request revision</strong> if the citizen must fix something first.
          </p>
          <div className="gate-actions pt-1">
            <button
              type="button"
              className="cr-btn cr-btn-primary"
              disabled={pending}
              onClick={() =>
                void run(() => acceptAssignment(row.id), false, {
                  title: 'Accept this assignment?',
                  message: 'It moves to Ongoing and your supervisor is told you have started.',
                  confirmLabel: 'Accept',
                })
              }
            >
              {pending ? 'Accepting…' : 'Accept'}
            </button>
            <button
              type="button"
              className="cr-btn cr-btn-danger"
              disabled={pending}
              onClick={() => setDialog('decline')}
            >
              Decline
            </button>
            <button
              type="button"
              className="cr-btn !border-status-amber-wash !bg-status-amber-wash !text-status-amber"
              disabled={pending}
              onClick={() => setDialog('revision')}
            >
              Request revision
            </button>
          </div>
        </section>
      ) : null}

      {/* ── A colleague's request, still theirs to accept (takeover.ts) ── */}
      {mode === 'staff' && row.needsTriage && !row.isMine && row.takeoverBlocked ? (
        <section className="dm-panel-strong space-y-2 text-[length:var(--fs-small)] text-ink">
          <p className="font-bold text-green-deep">Awaiting Acceptance</p>
          <p>{row.takeoverBlocked}</p>
        </section>
      ) : null}

      {/* ── Staff colleague pick-up: assigned but not yet accepted ── */}
      {mode === 'staff' && row.needsTriage && !row.isMine && !row.takeoverBlocked ? (
        <section className="dm-panel-strong space-y-2 text-[length:var(--fs-small)] text-ink">
          <p className="font-bold text-green-deep">Awaiting Acceptance</p>
          <p>
            Assigned to <strong className="text-green-deep">{row.assignedStaff || 'a colleague'}</strong>, who has not started yet. You can pick this request up and process it on your own.
          </p>
          <div className="gate-actions pt-1">
            <button
              type="button"
              className="cr-btn cr-btn-primary"
              disabled={pending}
              onClick={() =>
                void run(() => acceptAssignment(row.id), false, {
                  title: 'Pick up this request?',
                  message: 'It becomes yours and moves to Ongoing.',
                  confirmLabel: 'Pick up & Start',
                })
              }
            >
              {pending ? 'Picking up…' : 'Pick up & Start Processing'}
            </button>
          </div>
        </section>
      ) : null}

      {/* ── Staff colleague read-only status notice ── */}
      {mode === 'staff' && row.assignedTo && !row.needsTriage && !row.isMine && !isTerminal ? (
        <section className="dm-panel-strong space-y-2 text-base text-ink">
          <div className="flex items-center gap-2">
            <span className="pill p-muted text-sm">{row.statusLabel}</span>
            <p className="font-bold text-green-deep">
              {row.status === DocumentStatus.InReview ? 'Awaiting Supervisor Review' : 'Handled by Department Colleague'}
            </p>
          </div>
          <p className="text-sm text-ink-soft">
            {row.status === DocumentStatus.InReview
              ? `Submitted by ${row.assignedStaff || 'a colleague'} for supervisor approval.`
              : `Currently being processed by ${row.assignedStaff || 'a colleague'}.`}
          </p>
        </section>
      ) : null}

      {/* ── Staff clearance pending notice ── */}
      {mode === 'staff' && row.isMine && row.status === DocumentStatus.InReview ? (
        <section className="dm-panel-strong space-y-2 text-base text-ink">
          <div className="flex items-center gap-2">
            <span className="pill p-brass text-sm">Review & Approval</span>
            <p className="font-bold text-green-deep">Awaiting Supervisor Review</p>
          </div>
          <p className="text-sm text-ink-soft">
            You have completed processing and submitted this request for supervisor approval. Once confirmed by your supervisor, the citizen will be notified with claiming details.
          </p>
        </section>
      ) : null}

      {/* ── Status cockpit (staff processing only; supervisors use the clearance / assignment panels above) ──── */}
      {row.canAdvance &&
      !isTerminal &&
      mode === 'staff' &&
      !row.needsTriage &&
      row.status !== DocumentStatus.InReview ? (
        <div className="gate-actions mt-3">
          {mode === 'staff' && row.status === DocumentStatus.InProgress && row.supervisorNotes ? (
            <div className="mb-3 w-full rounded-lg border border-amber-300 bg-amber-50 p-3 text-base text-amber-950">
              <div className="flex items-center gap-1.5 font-bold text-amber-900">
                <svg className="h-4 w-4 shrink-0 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                </svg>
                Supervisor Requested Revision
              </div>
              <p className="mt-1 text-sm leading-relaxed text-amber-900">{row.supervisorNotes}</p>
              <p className="mt-2 text-sm font-semibold text-amber-700">Please address the requested corrections and resubmit for supervisor review.</p>
            </div>
          ) : null}

          {row.status === DocumentStatus.OnHold ? (
            <button
              type="button"
              className="cr-btn cr-btn-primary"
              disabled={pending}
              onClick={() =>
                void run(() => unholdDocument(row.id), false, {
                  title: 'Lift the hold?',
                  message: 'The request picks up where it stopped.',
                  confirmLabel: 'Lift hold',
                })
              }
            >
              Lift hold
            </button>
          ) : (
            <>
              {mode === 'staff' && row.status === DocumentStatus.InProgress ? (
                <>
                  <button
                    type="button"
                    className="btn-step btn-step-fwd"
                    disabled={pending}
                    onClick={() => setDialog('clearance')}
                  >
                    {row.supervisorNotes ? 'Resubmit for Supervisor Review' : 'Submit for Supervisor Review'}
                  </button>
                  {/* The staff member's choice: finish it themselves, unless a supervisor sent it back. */}
                  {row.isMine && !row.supervisorNotes ? (
                    <button
                      type="button"
                      className="btn-step btn-step-fwd"
                      disabled={pending}
                      onClick={() => setDialog('approve_clearance')}
                    >
                      Approve
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn-step btn-step-return"
                    disabled={pending}
                    onClick={() => setDialog('return')}
                  >
                    Return for Submission
                  </button>
                  <button
                    type="button"
                    className="cr-btn"
                    disabled={pending}
                    onClick={() => setDialog('release_pool')}
                  >
                    Pass to Another Staff
                  </button>
                </>
              ) : row.status === DocumentStatus.Returned ? (
                <button
                  type="button"
                  className="btn-step btn-step-fwd"
                  disabled={pending}
                  onClick={() =>
                    void run(
                      () =>
                        setDocumentStatus(row.id, {
                          expectedStatus: row.status,
                          status: DocumentStatus.InProgress,
                        }),
                      false,
                      { title: 'Resume this request?', message: 'It goes back to Ongoing.', confirmLabel: 'Resume' },
                    )
                  }
                >
                  Resume (back to Ongoing)
                </button>
              ) : row.status === DocumentStatus.Pending &&
                (row.assignedTo === null || row.needsTriage) ? null : (
                <button
                  type="button"
                  className="btn-step btn-step-fwd"
                  disabled={pending}
                  onClick={() => setDialog('advance')}
                >
                  Advance
                </button>
              )}

              {row.status !== DocumentStatus.Returned &&
              !(mode === 'staff' && row.status === DocumentStatus.InProgress) ? (
                <>
                  {row.status !== DocumentStatus.Pending ? (
                    <button
                      type="button"
                      className="btn-step btn-step-back"
                      disabled={pending}
                      onClick={() => setDialog('revert')}
                    >
                      Move back
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn-step btn-step-return"
                    disabled={pending}
                    onClick={() => setDialog('return')}
                  >
                    Return for revision
                  </button>
                  <button
                    type="button"
                    className="btn-step btn-step-hold"
                    disabled={pending}
                    onClick={() => setDialog('hold')}
                  >
                    Put on hold
                  </button>
                </>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {/* ── Oversight: watch, and push — never reassign ─────────────────── */}
      {mode === 'oversight' ? (
        <section className="dm-panel-strong text-[length:var(--fs-small)] text-ink">
          {row.assignedTo ? (
            <p>
              Being handled by{' '}
              <strong className="text-green-deep">{row.assignedStaff || 'a staff member'}</strong>
              {row.department ? ` at the ${row.department}` : ''}. The stage is theirs to advance;
              use <strong>Notify</strong> if it needs a push.
            </p>
          ) : (
            <p>
              {row.department
                ? `Not assigned yet. The ${row.department} supervisors assign it.`
                : 'This request reached no office: its request type has none. Give the type an office on the Request Types page.'}
            </p>
          )}
          {!isTerminal ? (
            <div className="mt-3">
              <NotifyButton
                subject={{
                  documentId: row.id,
                  tracking: row.trackingNumber,
                  type: row.documentType,
                  citizen: row.citizenName,
                  purpose: row.purpose,
                  stageLabel: row.statusLabel,
                  office: row.department,
                  assignee: row.assignedStaff,
                  over: row.overSla,
                }}
              />
            </div>
          ) : null}
        </section>
      ) : null}

      {/* ── Dialogs ────────────────────────────────────────────────────── */}
      {dialog === 'advance' ? (
        <AdvanceDialog
          row={row}
          pending={pending}
          errors={errors}
          onCancel={() => setDialog(null)}
          onSubmit={(claimDate, note) =>
            run(() =>
              advanceDocument(row.id, { expectedStatus: row.status, claimDate, note }),
            )
          }
        />
      ) : null}

      {dialog === 'revert' ? (
        <ReasonDialog
          title="Move back a stage"
          hint="Moving a request backwards always carries a reason — it is part of the audit trail."
          submitLabel="Move back"
          required
          pending={pending}
          errors={errors}
          onCancel={() => setDialog(null)}
          onSubmit={(reason) =>
            run(() => revertDocument(row.id, { expectedStatus: row.status, reason }))
          }
        />
      ) : null}

      {dialog === 'return' ? (
        <ReasonDialog
          title="Return for Submission"
          hint="Say what the citizen needs to fix — this is shown on their tracking page."
          submitLabel="Return for Submission"
          required
          pending={pending}
          errors={errors}
          onCancel={() => setDialog(null)}
          onSubmit={(reason) =>
            run(() =>
              setDocumentStatus(row.id, {
                expectedStatus: row.status,
                status: DocumentStatus.Returned,
                reason,
              }),
            )
          }
        />
      ) : null}

      {dialog === 'deny' ? (
        <ReasonDialog
          title="Deny Request"
          hint="The official refusal reason is sent to the citizen and recorded on the document."
          submitLabel="Deny"
          danger
          required
          pending={pending}
          errors={errors}
          onCancel={() => setDialog(null)}
          onSubmit={(reason) => run(() => denyDocument(row.id, reason))}
        />
      ) : null}

      {dialog === 'decline' ? (
        <ReasonDialog
          title="Decline assignment"
          hint="It goes back to the supervisor's queue. Telling them why helps them reassign it."
          submitLabel="Decline"
          pending={pending}
          errors={errors}
          onCancel={() => setDialog(null)}
          onSubmit={(reason) => run(() => declineAssignment(row.id, reason))}
        />
      ) : null}

      {dialog === 'revision' ? (
        <ReasonDialog
          title="Request revision"
          hint="Say what the citizen needs to fix before this can be worked on."
          submitLabel="Return for revision"
          required
          pending={pending}
          errors={errors}
          onCancel={() => setDialog(null)}
          onSubmit={(reason) => run(() => requestRevision(row.id, reason))}
        />
      ) : null}

      {dialog === 'clearance' ? (
        <ClearanceDialog
          row={row}
          pending={pending}
          errors={errors}
          onCancel={() => setDialog(null)}
          onSubmit={(note, claimDate) =>
            run(() => submitForClearanceDocument(row.id, note, claimDate))
          }
        />
      ) : null}

      {dialog === 'approve_clearance' ? (
        <ApproveClearanceDialog
          row={row}
          bySelf={mode === 'staff'}
          pending={pending}
          errors={errors}
          onCancel={() => setDialog(null)}
          onSubmit={(input) =>
            run(() => approveClearanceDocument(row.id, input))
          }
        />
      ) : null}

      {dialog === 'return_staff' ? (
        <ReasonDialog
          title="Return for Revision"
          hint="Specify what clerical errors or missing documents need to be resolved. The citizen will NOT see these internal remarks; their public tracker remains in an active Processing state."
          submitLabel="Return for Revision"
          required
          pending={pending}
          errors={errors}
          onCancel={() => setDialog(null)}
          onSubmit={(remarks) => run(() => returnToStaffDocument(row.id, remarks))}
        />
      ) : null}

      {dialog === 'hold' ? (
        <HoldDialog
          pending={pending}
          errors={errors}
          onCancel={() => setDialog(null)}
          onSubmit={(input) => run(() => holdDocument(row.id, input), false)}
        />
      ) : null}

      {dialog === 'release_pool' ? (
        <ReasonDialog
          title="Pass to Another Staff"
          hint="Can't continue with this request? It will go back to Pending so another staff member can take it. Your supervisor will be notified."
          submitLabel="Pass Request"
          placeholder="Reason (optional), e.g. On field work until Friday"
          danger
          pending={pending}
          errors={errors}
          onCancel={() => setDialog(null)}
          onSubmit={(reason) =>
            run(() => releaseToPoolDocument(row.id, reason || null))
          }
        />
      ) : null}
    </div>
  );
}

function DialogShell({
  title,
  children,
  errors,
}: {
  title: string;
  children: React.ReactNode;
  errors: string[];
}) {
  return (
    <div className="gate-modal" role="dialog" aria-modal="true">
      <div className="gate-modal-card">
        <h3 className="text-xl font-semibold text-ink">{title}</h3>
        {errors.length > 0 ? (
          <ul className="gate-errors" role="alert">
            {errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        ) : null}
        {children}
      </div>
    </div>
  );
}

function AdvanceDialog({
  row,
  pending,
  errors,
  onCancel,
  onSubmit,
}: {
  row: ReviewRow;
  pending: boolean;
  errors: string[];
  onCancel: () => void;
  onSubmit: (claimDate: string, note: string | null) => void;
}) {
  const todayIso = localIsoDate(new Date());
  const usable = (day: string | null): day is string => day !== null && day >= todayIso;
  const setPassed = row.claimOn !== null && !usable(row.claimOn);
  const [claimDate, setClaimDate] = useState(
    usable(row.claimOn) ? row.claimOn : usable(row.requestedClaimOn) ? row.requestedClaimOn : '',
  );
  const [note, setNote] = useState('');

  return (
    <DialogShell title="Advance this request" errors={errors}>
      <label className="gate-claim-label" htmlFor={`claim-${row.id}`}>
        Claiming date
      </label>
      <CalendarPickerField
        id={`claim-${row.id}`}
        value={claimDate}
        onChange={setClaimDate}
        todayIso={todayIso}
        minDate={todayIso}
        modalTitle="Select Claiming Date"
        placeholder="Select a claiming date…"
        triggerClassName="st-filter-field cz-date-trigger mt-1 text-base"
        facilityResourceId={row.booking && !row.booking.isEquipment ? row.booking.resourceId : null}
        allowClear={false}
      />
      <p className="gate-claim-hint">
        {setPassed
          ? `The claiming date (${row.claimDate}) has passed. Pick a new one for the citizen.`
          : 'The day the citizen can collect. Their reservation, if any, moves with it.'}
        {row.requestedClaimDate ? ` They asked for ${row.requestedClaimDate}.` : ''}
      </p>

      <label className="gate-claim-label mt-3" htmlFor={`note-${row.id}`}>
        Note <span className="text-ink-soft">(optional)</span>
      </label>
      <textarea
        id={`note-${row.id}`}
        className="st-filter-field mt-1 h-auto py-2"
        rows={3}
        value={note}
        onChange={(event) => setNote(event.target.value)}
        maxLength={1000}
      />

      <div className="gate-actions mt-4">
        <button
          type="button"
          className="cr-btn cr-btn-primary"
          disabled={pending || claimDate === ''}
          onClick={() => onSubmit(claimDate, note.trim() || null)}
        >
          {pending ? 'Saving…' : 'Advance'}
        </button>
        <button
          type="button"
          className="cr-btn cr-btn-ghost"
          disabled={pending}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </DialogShell>
  );
}


function localIsoDate(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function ReasonDialog({
  title,
  hint,
  submitLabel,
  required = false,
  placeholder,
  danger = false,
  pending,
  errors,
  onCancel,
  onSubmit,
}: {
  title: string;
  hint: string;
  submitLabel: string;
  required?: boolean;
  placeholder?: string;
  danger?: boolean;
  pending: boolean;
  errors: string[];
  onCancel: () => void;
  onSubmit: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');

  return (
    <DialogShell title={title} errors={errors}>
      <p className="gate-claim-hint">{hint}</p>
      <textarea
        placeholder={placeholder}
        className="st-filter-field mt-2 h-auto py-2"
        rows={4}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        maxLength={1000}
        autoFocus
      />
      <div className="gate-actions mt-4">
        <button
          type="button"
          className={`cr-btn ${danger ? 'cr-btn-danger' : 'cr-btn-primary'}`}
          disabled={pending || (required && reason.trim() === '')}
          onClick={() => onSubmit(reason.trim())}
        >
          {pending ? 'Saving…' : submitLabel}
        </button>
        <button
          type="button"
          className="cr-btn cr-btn-ghost"
          disabled={pending}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </DialogShell>
  );
}

function HoldDialog({
  pending,
  errors,
  onCancel,
  onSubmit,
}: {
  pending: boolean;
  errors: string[];
  onCancel: () => void;
  onSubmit: (input: { holdReason: string; blockedBy: string; holdUntil: string | null }) => void;
}) {
  const [holdReason, setHoldReason] = useState('');
  const [blockedBy, setBlockedBy] = useState<string>(BLOCKED_BY[0]);
  const [holdUntil, setHoldUntil] = useState('');

  return (
    <DialogShell title="Put on hold" errors={errors}>
      <p className="gate-claim-hint">
        The deadline clock pauses while a request is on hold, so say who it is waiting on — a
        forgotten hold is chased on its own schedule.
      </p>

      <label className="gate-claim-label mt-3" htmlFor="blocked-by">
        Waiting on
      </label>
      <select
        id="blocked-by"
        className="st-filter-field mt-1"
        value={blockedBy}
        onChange={(event) => setBlockedBy(event.target.value)}
      >
        {BLOCKED_BY.map((who) => (
          <option key={who} value={who}>
            {who.charAt(0).toUpperCase() + who.slice(1)}
          </option>
        ))}
      </select>

      <label className="gate-claim-label mt-3" htmlFor="hold-reason">
        Reason
      </label>
      <textarea
        id="hold-reason"
        className="st-filter-field mt-1 h-auto py-2"
        rows={3}
        value={holdReason}
        onChange={(event) => setHoldReason(event.target.value)}
        maxLength={1000}
      />

      <label className="gate-claim-label mt-3" htmlFor="hold-until">
        Expected to resume <span className="text-ink-soft">(optional)</span>
      </label>
      <CalendarPickerField
        id="hold-until"
        value={holdUntil}
        onChange={setHoldUntil}
        todayIso={localIsoDate(new Date())}
        minDate={localIsoDate(new Date())}
        modalTitle="Expected Resume Date"
        placeholder="Select resume date…"
        triggerClassName="st-filter-field cz-date-trigger mt-1 text-base"
      />

      <div className="gate-actions mt-4">
        <button
          type="button"
          className="cr-btn cr-btn-primary"
          disabled={pending || holdReason.trim() === ''}
          onClick={() =>
            onSubmit({ holdReason: holdReason.trim(), blockedBy, holdUntil: holdUntil || null })
          }
        >
          {pending ? 'Saving…' : 'Put on hold'}
        </button>
        <button
          type="button"
          className="cr-btn cr-btn-ghost"
          disabled={pending}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </DialogShell>
  );
}

function ClearanceDialog({
  row,
  pending,
  errors,
  onCancel,
  onSubmit,
}: {
  row: ReviewRow;
  pending: boolean;
  errors: string[];
  onCancel: () => void;
  onSubmit: (note: string | null, claimDate?: string | null) => void;
}) {
  const todayIso = localIsoDate(new Date());
  const usable = (day: string | null): day is string => day !== null && day >= todayIso;
  const requiresClaimDate = row.claimDatePolicy === 'required';
  const [claimDate, setClaimDate] = useState(
    usable(row.claimOn) ? row.claimOn : usable(row.requestedClaimOn) ? row.requestedClaimOn : '',
  );
  const [note, setNote] = useState('');
  const unchecked = row.requirements.filter(
    (requirement) => requirement.isMandatory && !requirement.verified,
  );
  const bookingWaiting =
    row.booking !== null &&
    (row.booking.state === 'cancelled' ||
      (row.booking.state === 'pending' && (row.booking.isEquipment || row.booking.clash)));
  const missingClaimDate = requiresClaimDate && claimDate === '';

  return (
    <DialogShell
      title={row.supervisorNotes ? 'Resubmit for Supervisor Review' : 'Submit for Supervisor Review'}
      errors={errors}
    >
      <p className="gate-claim-hint">
        Submits this request to your office supervisor for approval. All mandatory requirements
        {row.booking ? ' and booking checks' : ''} are verified automatically.
      </p>

      {unchecked.length > 0 || bookingWaiting ? (
        <ul className="gate-checks mt-3">
          {unchecked.length > 0 ? (
            <li className="no">
              Verify required documents first: {unchecked.map((r) => r.label).join(', ')}
            </li>
          ) : null}
          {bookingWaiting ? (
            <li className="no">
              {row.booking?.clash
                ? 'Resolve the conflicting reservation date before submitting.'
                : 'Approve the borrowing/reservation card above before submitting.'}
            </li>
          ) : null}
        </ul>
      ) : null}

      {requiresClaimDate ? (
        <>
          <label className="gate-claim-label mt-3 block" htmlFor={`clearance-claim-${row.id}`}>
            Claiming date <span className="text-status-red">*</span>
          </label>
          <CalendarPickerField
            id={`clearance-claim-${row.id}`}
            value={claimDate}
            onChange={setClaimDate}
            todayIso={todayIso}
            minDate={todayIso}
            modalTitle="Select Claiming Date"
            placeholder="Select pickup / claiming date…"
            triggerClassName="st-filter-field cz-date-trigger mt-1 text-base"
            allowClear={false}
          />
        </>
      ) : null}

      <label className="gate-claim-label mt-3 block" htmlFor={`clearance-note-${row.id}`}>
        Handover note for supervisor <span className="text-ink-soft">(optional)</span>
      </label>
      <textarea
        id={`clearance-note-${row.id}`}
        className="st-filter-field mt-1 h-auto w-full py-2"
        rows={3}
        value={note}
        onChange={(event) => setNote(event.target.value)}
        placeholder="Add any internal handover notes for the supervisor..."
      />

      <div className="gate-actions mt-4">
        <button
          type="button"
          className="cr-btn cr-btn-primary"
          disabled={pending || unchecked.length > 0 || bookingWaiting || missingClaimDate}
          onClick={() => onSubmit(note.trim() || null, requiresClaimDate ? claimDate : null)}
        >
          {pending ? 'Submitting…' : 'Submit for Supervisor Review'}
        </button>
        <button
          type="button"
          className="cr-btn cr-btn-ghost"
          disabled={pending}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </DialogShell>
  );
}

function ApproveClearanceDialog({
  row,
  bySelf = false,
  pending,
  errors,
  onCancel,
  onSubmit,
}: {
  row: ReviewRow;
  /** The assigned staff member approving without a supervisor. */
  bySelf?: boolean;
  pending: boolean;
  errors: string[];
  onCancel: () => void;
  onSubmit: (input: { claimDate?: string | null; note?: string | null }) => void;
}) {
  const todayIso = localIsoDate(new Date());
  const usable = (day: string | null): day is string => day !== null && day >= todayIso;
  const initialClaim =
    row.claimDatePolicy === 'none'
      ? ''
      : usable(row.claimOn)
        ? row.claimOn
        : row.claimDatePolicy === 'required' && usable(row.requestedClaimOn)
          ? row.requestedClaimOn
          : '';
  const [claimDate, setClaimDate] = useState(initialClaim);
  const [note, setNote] = useState('');
  const unchecked = row.requirements.filter(
    (requirement) => requirement.isMandatory && !requirement.verified,
  );
  // For staff, a venue with no clash is approved along with the request.
  const bookingWaiting =
    row.booking !== null &&
    (row.booking.state === 'cancelled' ||
      (row.booking.state === 'pending' && (!bySelf || row.booking.isEquipment || row.booking.clash)));
  const facilityResourceId =
    row.booking && !row.booking.isEquipment ? row.booking.resourceId : null;

  return (
    <DialogShell title="Approve Request" errors={errors}>
      <p className="gate-claim-hint">
        {bySelf
          ? `Approves this request yourself, without supervisor review. It is marked ${row.claimDatePolicy === 'none' ? 'Complete' : 'Ready for Claim'} and the citizen is notified now.`
          : row.claimDatePolicy === 'none'
          ? 'Approves staff verification and marks this service request Complete, notifying the citizen.'
          : 'Approves staff verification and marks this request Complete / Ready for Claim, notifying the citizen.'}
      </p>

      {unchecked.length > 0 || bookingWaiting ? (
        <ul className="gate-checks mt-3">
          {unchecked.length > 0 ? (
            <li className="no">
              Check required prerequisites first: {unchecked.map((r) => r.label).join(', ')}
            </li>
          ) : null}
          {bookingWaiting ? (
            <li className="no">
              Approve reservation dependencies first
            </li>
          ) : null}
        </ul>
      ) : null}

      {row.claimDatePolicy !== 'none' ? (
        <>
          <label className="gate-claim-label mt-3 block" htmlFor={`approve-claim-date-${row.id}`}>
            {row.claimDatePolicy === 'optional' ? (
              <>
                New claiming date <span className="text-ink-soft">(optional)</span>
              </>
            ) : (
              'Claiming date'
            )}
          </label>
          <CalendarPickerField
            id={`approve-claim-date-${row.id}`}
            value={claimDate}
            onChange={setClaimDate}
            todayIso={todayIso}
            minDate={todayIso}
            modalTitle={
              row.claimDatePolicy === 'optional'
                ? 'Select New Claiming Date (Optional)'
                : 'Select Claiming Date'
            }
            placeholder={
              row.claimDatePolicy === 'optional'
                ? 'Leave unset to use booked schedule…'
                : 'Select claiming date…'
            }
            triggerClassName="st-filter-field cz-date-trigger mt-1 text-base"
            facilityResourceId={row.claimDatePolicy === 'optional' ? facilityResourceId : null}
            allowClear={row.claimDatePolicy === 'optional'}
          />
        </>
      ) : null}

      <label className="gate-claim-label mt-3 block" htmlFor={`approve-clearance-note-${row.id}`}>
        Remarks / instructions <span className="text-ink-soft">(optional)</span>
      </label>
      <textarea
        id={`approve-clearance-note-${row.id}`}
        className="st-filter-field mt-1 h-auto w-full py-2"
        rows={3}
        value={note}
        onChange={(event) => setNote(event.target.value)}
        placeholder={
          row.claimDatePolicy === 'none'
            ? 'Optional completion note for the requester'
            : 'e.g. Claim at Window 3, bring a valid ID'
        }
      />
      <p className="gate-claim-hint mt-1">Sent to the citizen with the completion notice.</p>

      <div className="gate-actions mt-4">
        <button
          type="button"
          className="cr-btn cr-btn-primary"
          disabled={pending || unchecked.length > 0 || bookingWaiting || (bySelf && row.claimDatePolicy === 'required' && !claimDate)}
          onClick={() =>
            onSubmit({
              claimDate: row.claimDatePolicy === 'none' ? null : claimDate || null,
              note: note.trim() || null,
            })
          }
        >
          {pending ? 'Approving…' : 'Approve'}
        </button>
        <button
          type="button"
          className="cr-btn cr-btn-ghost"
          disabled={pending}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </DialogShell>
  );
}
