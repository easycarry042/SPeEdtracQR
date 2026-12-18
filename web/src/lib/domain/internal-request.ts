import { db, id, toId } from '@/lib/db';
import { formatNaive, forHumans } from '@/lib/time';
import { routes } from '@/lib/routes';
import { DocumentStatus, isTerminal } from '@/lib/domain/document-status';
import { STEP_STATUS, statusBadge, type RequestStepRow } from '@/lib/domain/request-step';
import {
  canActOnCurrentStep,
  canBeRevisedBy,
  canReceiveCurrentStep,
  currentRequestStep,
  currentStepHasCustody,
  internalStatusBand,
  internalStatusLabel,
  isInternal,
  isSoftCopy,
  statusOf,
} from '@/lib/domain/document';
import { currentCustody, custodyTrail, captureLabel, type CustodyEntry } from '@/lib/domain/custody';
import { activeDepartments, recipients, type FormDepartment, type FormRecipient } from '@/lib/domain/internal-request-form';
import { ensureStampedCopy, isStampable, isStampedPath } from '@/lib/domain/qr-stamp';
import { officeStampCode } from '@/lib/domain/office-stamp';
import { privateExists } from '@/lib/storage';
import {
  EMPTY_PLAN,
  canSignCurrentLevel,
  isOfficeHead,
  ownLevelLater,
  planView,
  reviewPlansFor,
  waitingOnReview,
} from '@/lib/domain/office-review';
import type { ReviewLevelView } from '@/lib/domain/office-review-kinds';
import type { Actor } from '@/lib/auth/actor';

/**
 * One internal request, as its page needs it: the chain, the scan trail, and
 * which panel this viewer gets — receive, review (their rank's turn in the
 * office's hierarchy), decide, or revise.
 *
 * Port of `InternalRequestController@show`. Receiving comes first and deciding
 * waits on it: anyone at the holding office may scan a paper folder in, but
 * only the office's supervisor (or a soft copy's named recipient) approves,
 * returns, denies or completes — after the office's review levels have signed,
 * unless the supervisor (the Head) decides without waiting.
 */
export type ChainRow = {
  id: number;
  order: number;
  office: string;
  officeCode: string;
  action: string;
  status: string;
  statusLabel: string;
  band: string;
  actedBy: string | null;
  actedAt: string | null;
  startedAt: string | null;
  recipient: string | null;
  remarks: string | null;
  signatureUrl: string | null;
  /** The office's review levels on this hop (office hierarchy). */
  reviews: ReviewLevelView[];
};

export type InternalRequestDetail = {
  id: number;
  trackingNumber: string;
  purpose: string;
  documentType: string;
  description: string | null;
  status: string;
  statusLabel: string;
  band: string;
  isSoftCopy: boolean;
  filedBy: string | null;
  filedByOffice: string | null;
  filedOn: string;
  qrUrl: string | null;
  stickerUrl: string;
  chain: ChainRow[];
  custodyTrail: CustodyEntry[];
  /** Who holds it now, for the "document in hand" line on the decision card. */
  heldBy: { name: string | null; how: string } | null;
  attachments: Array<{ id: number; url: string; label: string; ext: string; isStamped: boolean }>;
  /** Primary QR-stamped attachment (or first attachment) to open when snipping the QR on screen. */
  stampedAttachment: { id: number; url: string; label: string; ext: string } | null;
  /** The newest image or PDF — the one an office's RECEIVED stamp goes on. */
  stampTarget: { url: string; ext: string } | null;
  /** Office stamps already on the file, so the next one starts clear of them. */
  officeStampCount: number;
  currentStep: {
    id: number;
    office: string;
    officeCode: string;
    action: string;
    recipient: string | null;
    recipientId: number | null;
    sinceHuman: string | null;
  } | null;
  /** The hop queued when the request was filed, if any — it answers "where next". */
  queuedNext: { office: string; officeCode: string } | null;
  returnedStep: { office: string | null; actedBy: string | null; remarks: string | null } | null;
  /** May act on the hop at all (its office's Head, or a soft copy's recipient). */
  canAct: boolean;
  /** May decide now: acts on it, and either is the Head or every level signed. */
  canDecide: boolean;
  canReceive: boolean;
  /**
   * The office's review levels on the open hop. `isHead`: this viewer decides
   * without waiting; `evaluateAs`: the level this viewer signs now, if it is
   * their turn; `laterAs`: their own level, still behind someone else's.
   */
  review: {
    levels: ReviewLevelView[];
    current: string | null;
    waiting: number;
    isHead: boolean;
    evaluateAs: string | null;
    nextAfterEvaluation: string | null;
    laterAs: string | null;
  };
  canEvaluate: boolean;
  canRevise: boolean;
  hasCustody: boolean;
  /** Approving affixes a signature, so the panel says when there is none to affix. */
  hasSignature: boolean;
  forwardDepartments: FormDepartment[];
  forwardRecipients: Record<number, FormRecipient[]>;
};

const DETAIL_SELECT = {
  id: true,
  tracking_number: true,
  document_type: true,
  purpose: true,
  description: true,
  status: true,
  origin: true,
  has_hard_copy: true,
  created_by: true,
  created_at: true,
  qr_code_path: true,
  requesting_department_id: true,
  requestingDepartment: { select: { name: true } },
  creator: { select: { name: true } },
  document_attachments: {
    select: { id: true, file_path: true },
    orderBy: { sort_order: 'asc' },
  },
} as const;

function extensionOf(path: string): string {
  const match = /\.([^.\\/]+)$/.exec(path);

  return match ? match[1].toUpperCase() : '';
}

export async function internalRequestDetail(
  documentId: number,
  actor: Actor | null,
): Promise<InternalRequestDetail | null> {
  const document = await db.documents.findFirst({
    where: { id: id(documentId), deleted_at: null },
    select: DETAIL_SELECT,
  });

  if (!document || !isInternal(document)) {
    return null;
  }

  let rawAttachments = document.document_attachments;
  const hasStamped = rawAttachments.some((row) => isStampedPath(row.file_path));
  const hasStampable = rawAttachments.some((row) => isStampable(row.file_path));

  if (!hasStamped && hasStampable) {
    const createdPath = await ensureStampedCopy(documentId);
    if (createdPath) {
      rawAttachments = await db.document_attachments.findMany({
        where: { document_id: document.id },
        select: { id: true, file_path: true },
        orderBy: { sort_order: 'asc' },
      });
    }
  }

  const mappedAttachments = rawAttachments
    .map((attachment) => {
      const isStamped = isStampedPath(attachment.file_path);
      const stampedBy = officeStampCode(attachment.file_path);
      return {
        id: toId(attachment.id),
        url: routes.attachmentsShow(toId(attachment.id)),
        label: isStamped
          ? 'QR-stamped copy'
          : stampedBy
            ? `Stamped RECEIVED by ${stampedBy}`
            : 'Original upload',
        ext: extensionOf(attachment.file_path),
        isStamped,
      };
    })
    .sort((a, b) => Number(b.isStamped) - Number(a.isStamped));

  const stampedAttachment =
    mappedAttachments.find((a) => a.isStamped) ?? mappedAttachments[0] ?? null;

  // Attachments are read in upload order, so the last stampable one is newest.
  const newestStampable = [...rawAttachments].reverse().find((row) => isStampable(row.file_path));
  const stampTarget = newestStampable
    ? {
        url: routes.attachmentsShow(toId(newestStampable.id)),
        ext: extensionOf(newestStampable.file_path).toLowerCase(),
      }
    : null;

  const requestingDepartmentId =
    document.requesting_department_id === null
      ? null
      : toId(document.requesting_department_id);

  const [steps, step, trail, held, signerRow] = await Promise.all([
    db.request_steps.findMany({
      where: { document_id: document.id },
      orderBy: [{ step_order: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        step_order: true,
        action: true,
        status: true,
        acted_at: true,
        started_at: true,
        remarks: true,
        signature_path: true,
        recipient_id: true,
        department_id: true,
        department: { select: { name: true, code: true } },
        actor: { select: { name: true } },
        recipient: { select: { name: true } },
      },
    }),
    currentRequestStep(documentId),
    custodyTrail(documentId),
    currentCustody(documentId),
    actor
      ? db.users.findFirst({ where: { id: id(actor.id) }, select: { signature_path: true } })
      : Promise.resolve(null),
  ]);

  const hasCustody = await currentStepHasCustody(documentId, step);

  // Every hop's ladder in one read: the open hop's live, the closed ones as
  // recorded.
  const plans = await reviewPlansFor(
    steps.map((row) => ({ id: toId(row.id), department_id: toId(row.department_id), status: row.status })),
  );
  const plan = step ? (plans.get(step.id) ?? EMPTY_PLAN) : EMPTY_PLAN;

  const canAct = canActOnCurrentStep(document, step, actor);
  const canDecide = canAct && step !== null && waitingOnReview(actor, step, plan) === null;
  const canEvaluate = step !== null && canSignCurrentLevel(actor, step, plan);
  const laterLevel = ownLevelLater(actor, plan);
  const canReceive = canReceiveCurrentStep(document, step, actor);
  const canRevise = canBeRevisedBy(
    {
      origin: document.origin,
      status: document.status,
      created_by: document.created_by === null ? null : toId(document.created_by),
      requesting_department_id: requestingDepartmentId,
    },
    actor,
  );

  // The office holding the paper decides where it goes next, unless a hop was
  // already queued when the request was filed.
  const queued = steps.find((row) => row.status === STEP_STATUS.Pending) ?? null;

  const returned =
    statusOf(document) === DocumentStatus.Returned
      ? [...steps]
          .filter((row) => row.status === STEP_STATUS.Returned)
          .sort((a, b) => (b.acted_at?.getTime() ?? 0) - (a.acted_at?.getTime() ?? 0))[0] ?? null
      : null;

  // Only offered where a decision can actually be made, so the page does not
  // load every office's staff list for a read-only viewer.
  const needsForwardOptions = canDecide && hasCustody && queued === null;
  const forwardDepartments = needsForwardOptions
    ? (await activeDepartments()).filter((office) => office.id !== step?.department_id)
    : [];
  const forwardRecipients =
    needsForwardOptions && isSoftCopy(document)
      ? await recipients(forwardDepartments.map((office) => office.id))
      : {};

  return {
    id: documentId,
    trackingNumber: document.tracking_number,
    purpose: document.purpose ?? document.document_type,
    documentType: document.document_type,
    description: document.description,
    status: document.status,
    statusLabel: internalStatusLabel(
      { status: document.status, requesting_department_id: requestingDepartmentId },
      step,
      hasCustody,
    ),
    band: internalStatusBand(document),
    isSoftCopy: isSoftCopy(document),
    filedBy: document.creator?.name ?? null,
    filedByOffice: document.requestingDepartment?.name ?? null,
    filedOn: document.created_at ? formatNaive(document.created_at, 'M j, Y g:i A') : '—',
    qrUrl: document.qr_code_path ? routes.storage(document.qr_code_path) : null,
    stickerUrl: routes.documentsSticker(documentId),
    chain: steps.map((row) => {
      const badge = statusBadge(row.status);

      return {
        id: toId(row.id),
        order: row.step_order,
        office: row.department.name,
        officeCode: row.department.code,
        action: row.action,
        status: row.status,
        statusLabel: badge.label,
        band: badge.band,
        actedBy: row.actor?.name ?? null,
        actedAt: row.acted_at ? formatNaive(row.acted_at, 'M j, Y g:i A') : null,
        startedAt: row.started_at ? formatNaive(row.started_at, 'M j, Y g:i A') : null,
        recipient: row.recipient?.name ?? null,
        remarks: row.remarks,
        // The frozen signature affixed at approval, served to staff only.
        signatureUrl: row.signature_path ? routes.requestsStepsSignature(toId(row.id)) : null,
        reviews: planView(
          plans.get(toId(row.id)) ?? EMPTY_PLAN,
          row.status !== STEP_STATUS.Current || hasCustody,
        ),
      };
    }),
    custodyTrail: trail,
    heldBy: held ? { name: held.userName, how: captureLabel(held.method) } : null,
    attachments: mappedAttachments,
    stampTarget,
    officeStampCount: rawAttachments.filter((row) => officeStampCode(row.file_path) !== null).length,
    stampedAttachment: stampedAttachment
      ? {
          id: stampedAttachment.id,
          url: stampedAttachment.url,
          label: stampedAttachment.label,
          ext: stampedAttachment.ext,
        }
      : null,
    currentStep: step
      ? {
          id: step.id,
          office: step.departmentName,
          officeCode: step.departmentCode,
          action: step.action,
          recipient: step.recipientName,
          recipientId: step.recipient_id,
          sinceHuman: step.started_at ? forHumans(step.started_at) : null,
        }
      : null,
    queuedNext: queued
      ? { office: queued.department.name, officeCode: queued.department.code }
      : null,
    returnedStep: returned
      ? {
          office: returned.department.name,
          actedBy: returned.actor?.name ?? null,
          remarks: returned.remarks,
        }
      : null,
    canAct,
    canDecide,
    canReceive,
    review: {
      levels: planView(plan, hasCustody),
      current: plan.current?.title ?? null,
      waiting: plan.waiting.length,
      isHead: step !== null && isOfficeHead(actor, step.department_id),
      evaluateAs: canEvaluate ? (plan.current?.title ?? null) : null,
      nextAfterEvaluation: canEvaluate ? (plan.waiting[1]?.title ?? null) : null,
      laterAs: laterLevel?.title ?? null,
    },
    canEvaluate,
    canRevise,
    hasCustody,
    hasSignature: await privateExists(signerRow?.signature_path ?? null),
    forwardDepartments,
    forwardRecipients,
  };
}

/** Whether this request is finished, for the "nothing pending" line. */
export function isClosedRequest(detail: Pick<InternalRequestDetail, 'status'>): boolean {
  return isTerminal(statusOf(detail));
}

export type { RequestStepRow };
