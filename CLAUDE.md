# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

SPeED TraQR is a request tracking system for the City Government of San Pedro, Laguna, currently focused on the **City Tourism, Culture and Arts Office (CTCAO)**. Citizens (and other city offices) file requests online and get a QR-coded tracking number (`SPD-YYYYMMDD-XXXXXX`, 6 unambiguous base32 characters). Office-to-office requests are `INT-` numbers. Staff process requests and approve them (or send them to a supervisor to confirm), and the citizen claims when it is Ready for Claim.

It is a **Next.js (TypeScript) app in `web/`**, hosted on **Vercel with Supabase** (Postgres, Storage, Realtime). The original Laravel/PHP app was removed on 2026-10-26; it is in git history before that date if anything needs looking up.

## Working directory

Everything runs from `web/`. The repo root holds only docs (`DESIGN.md`, `PRODUCT.md`, `DATA_DICTIONARY.md`, `TESTING-INTERNAL-PROCESS.md`, `docs/`).

```bash
cd web
npm run dev                  # dev server on :3000
npx vitest run               # the test suite
npx tsc --noEmit             # typecheck
npm run build                # production build (run it before committing)
npm run db:deploy            # apply prisma/migrations (DIRECT_URL)
node scripts/seed-roles.mjs        # roles + permissions (Spatie-shaped tables)
node scripts/seed-departments.mjs  # the city offices
npm run db:seed:tourism            # CTCAO office, resources, placeholder staff, request types
npm run db:seed:am                 # Action Mamamayan office + its Clerk account (after seed-roles)
```

- **Tests and the database:** `tests/setup.ts` loads `web/.env`, and `web/.env` points at **Supabase**. The integration tests (`tests/integration`) and some unit tests that only partly mock `db` then read (and the rate-limit test writes) the live database. Run tests against a local Postgres instead: `DATABASE_URL=postgresql://postgres@127.0.0.1:5432/speedtraqr_ctcao npx vitest run`. That database needs a local Postgres with the migrations and the tourism seed; on a PC without one the tests that need it fail to connect, which is still better than letting them reach Supabase.
- Never print secrets from `.env` (DB password, mail password, keys).

## Architecture

- **Layers:** `src/lib/domain/*` = the business rules (they reach the database through Prisma); `src/app/actions/*` = `'use server'` write paths, each returning `{ ok, message }` rather than throwing; pages are server components wrapped in `AuthenticatedPage`. **Permissions are re-checked inside every server action** — an exported action is a public POST endpoint, so never leave an unused one exported.
- **Only types may cross into a `'use client'` component from a domain module.** Constants the browser needs live in client-safe modules (`request-kinds.ts`, `resource-kinds.ts`, `route-template.ts`). A function a server page calls must not live in a `'use client'` file.
- **Database is Postgres** (`prisma/schema.prisma`). Every schema change is a migration in `prisma/migrations` (never `prisma db push` alone — a fresh database is built only from migrations); every new table gets `ENABLE ROW LEVEL SECURITY` (no policies). Lookups that need case-insensitivity use `mode: 'insensitive'`.
- **Time:** timestamps are stored as naive Manila wall-clock (`lib/time.ts`). Compare stored times with `time.now()` / `addHours(now(), …)`, never `Date.now()` (8 hours off). Seal/QR maths that need a real epoch use `time.unixTimestamp()`.
- **Roles** live in Spatie-shaped tables (`roles`, `permissions`, `model_has_roles`, `model_type = 'App\\Models\\User'`), seeded by `scripts/seed-roles.mjs`: `staff`, `Supervisor`, `super_admin`, `Clerk`. The Clerk is Action Mamamayan's one-person account (`isClerk()`): it receives and decides on internal requests (`scan documents`, `act on internal requests`, `create internal requests`) and has nothing for citizen requests — it lands on Internal and its sidebar has no Dashboard. Department scoping: `lib/domain/scope.ts`.
- **URLs are byte-identical to the old app's** (`lib/routes.ts`) — QR stickers and emails already in people's hands encode them.
- **Files** go through `lib/storage.ts`: Supabase buckets `private` (uploads, served only by office-checked routes) and `public` (QR images, via `/storage/*`). Without `SUPABASE_URL`, files live in `web/storage/app` (gitignored). Never write to the filesystem directly — Vercel's is read-only.
- **Live updates:** `lib/realtime.ts` relays only PUBLIC `documents.{tracking}` events to Supabase Realtime (the client treats an event as "re-read", never as data). Without Supabase, an SSE route serves local dev.
- **Background work** uses `after()` (`queueMail`, `queueSms`). Mail needs `MAIL_HOST`; SMS needs `SMS_GATEWAY_URL` (`smsConfigured()`); without them nothing is sent and nothing is logged as sent.
- **Cron** (`vercel.json`, UTC; Hobby plan = once a day per job): `/api/cron/daily` at 07:00 Manila (SLA, holds, overdue loans) and `/api/cron/reclaim-unaccepted` at 10:00 Manila. Calls need `Authorization: Bearer $CRON_SECRET`.
- **UI conventions:** the page bar names the sidebar tab the page is under (`components/shell/section-title.ts`; `title` only labels `<main>`). The staff dashboard (`/my-dashboard`) lists oldest first and has three tabs — Pending, Ongoing, Returned for Revisions (`lib/domain/staff-queue.ts` decides which) — each for All or Assigned to me; held duplicates open from its summary line and finished requests are in History. Its sidebar badge and the staff bell's number both count only that person's own pending requests (assigned to them, not yet started; `nav-badges.ts`). Every list of open requests, on every page, is oldest first by `created_at`; finished work (History, Completed, Closed) is newest first. History (`/history`) has two tabs, Internal Requests and Citizen Requests (`?tab=`), each with its own filters and export; its details dialog words the activity log's own lines (`history-timeline.ts`: an unknown line is shown as recorded, so a new log wording needs a rule there to get a title and mark). Citizen names are saved in title case (`person-name.ts`). Every critical action asks first through `useConfirm()` (`components/confirm-dialog.tsx`, mounted by `AppShell`) — never `window.confirm`. Internal requests open in a modal over the Internal page (`/requests?open=<id>`); `/requests/[id]` sends anyone with the Internal page there. The internal scan camera opens in `CameraModal`. Logging out lands on `/login`.
- **Accessibility toolbar:** Sienna (accessibility-widget.pages.dev), loaded in the root layout from jsDelivr (pinned version), themed green in `globals.css`; inside the shell the sidebar's Accessibility row opens it. `ACCESSIBILITY_WIDGET=false` switches it off.
- **Public endpoints** are throttled in Postgres (`lib/rate-limit.ts`) and refuse cross-site `Origin`s.
- **Uploads on Vercel:** server actions accept 10 MB, but Vercel refuses bodies over 4.5 MB (direct-to-Storage uploads not built yet).

## Citizen request flow (staff do the work and approve, or ask a supervisor to)

Statuses (`lib/domain/document-status.ts`): **Pending → Ongoing (`in_progress`) → Pending Approval (`in_review`) → Ready for Claim (`completed`)**, plus Returned, On Hold, Denied. `approved` is retired (old rows read as Ready for Claim). Citizen surfaces use `CITIZEN_LABELS` ("Received & Queued" … "Ready for Pickup / Claiming").

0. **Screening** (`app/actions/request.ts`), in order: Google reCAPTCHA v2 checkbox (`lib/recaptcha.ts`, verified on the server; needs `RECAPTCHA_SITE_KEY` and `RECAPTCHA_SECRET_KEY`: a production build refuses every online request without them, development falls back to Google's test keys); a prompt when the same email filed the same type in the last 24 hours; the required files (a requirement marked mandatory must be attached, and `file-quality.ts` refuses tiny, blank or unreadable ones); then the daily allowance (`filing-limits.ts`: 5 per mailbox, with loose device and IP backstops). A duplicate filed anyway is **held** (`documents.quarantined_at`, `quarantine.ts`) in "Incoming / Unverified" (listed in the supervisor's Task Assignment tab; a line on the staff dashboard) until staff accept or reject it. `citizenFacing` leaves held requests out, so use it (not a bare `origin` check) in every staff queue, count and report.
1. **Intake**: the request is assigned to its type's **main usual handler**, or the next one On Duty (`assign-on-arrival.ts`; a held duplicate is assigned when staff accept it), and stays Pending until they accept. The supervisors and that person are belled (`new-request-notice.ts`). With no handler On Duty it waits unassigned in the office **pool** and the whole office is belled. `auto-dispatch.ts` picks the handler: `main_first` at intake, taking turns when an unaccepted assignment moves on.
2. **Staff:** accept an assignment, or **claim** from the pool (`review-actions.claim`, atomic) → Ongoing. Accepting bells the supervisors (`office-progress.ts`). Colleagues see every request but may **take over** an unaccepted one only when its assignee is On Leave or has not accepted within 2 hours of the assignment (`takeover.ts`, `ACCEPTANCE_WINDOW_HOURS`, shared with the escalation sweep); before that only a supervisor reassigns it. A takeover bells the previous assignee and logs `taken_over`.
3. **The staff member chooses: Approve** (`review-actions.approveClearance` on their own Ongoing request, same checks as submitting; → Ready for Claim, supervisors are belled; not offered on work a supervisor returned) **or Submit for Supervisor Review** (`review-actions.submitForClearance`): required files must be checked → Pending Approval; supervisors are belled.
4. **Supervisor** (own office only; super admins any): **Confirm & Release** (`review-actions.approveClearance`, from Pending Approval; the only other path to Ready for Claim) → stamps `reviewed_by/at`, tells the citizen by email (unless opted out), SMS (if a gateway is set) and a public thread message carrying the supervisor's note as claiming instructions; or **Return for Revision** (`returnToStaff`: back to Ongoing, the note kept in `supervisor_notes` — internal, never `remarks`, which the citizen's tracker shows); or **Deny** (terminal).
5. **Claim:** borrowed items are handed over on the Resources page only once Ready for Claim (`lending-desk.release` stamps `claimed_at`, never moves the status).

**Absent staff:**
- **On Duty / On Leave** toggle (`availability.ts`; self, own-office supervisor, or super admin). Going On Leave immediately hands that person's not-yet-accepted requests to another on-duty usual handler, else the pool. Work they already accepted stays theirs until they **Pass to Another Staff** (`releaseToPool`: back to Pending, unassigned) or the supervisor **reassigns** it (quick-reassign shows who is On Duty).
- **Escalation sweep** (`sweeps.reclaimUnacceptedRequests`, 10:00 Manila): requests assigned but not accepted within 2 hours move the same way.

Other rules:
- **Requirement checks:** an uploaded file must be opened (`?open=1`) before it can be marked checked (`requirement-review.ts`); nothing uploaded = checked at the counter.
- **Unapproved bookings hold their slot for 48 hours** (`lending.holdsSlot`); after that others may ask for it and the first approval wins.
- **Whose booking:** only the request's assigned staff member or a supervisor may approve, reschedule or cancel its booking (`booking-ownership.ts`); hand-over, returns, return dates and reminders are open to anyone at the counter.
- **Booking calendar** (`booking-calendar.ts`, staff and supervisors): read, never copied — approved reservations, plus approved (Ready for Claim) requests with a `needed_by` date and no reservation (services). So a cancel or reschedule shows at once and nothing is listed twice; pending reservations are approved on the review modal or the Resources page. The daily cron bells the assignee 3 days and 1 day ahead (`sweeps.remindUpcomingBookings`).
- **Bookings:** approving a booking needs the request assigned and accepted (`lending.ts`, `lending-desk.ts`); Ready for Claim needs the reservation approved (`status-gate.ts`).
- **CTCAO setup:** each request type has usual handlers and may ask one extra question (`request_types.details_label` → `documents.details`); the service types also ask their own fields (`service-details.ts`, by type name: date label, times, quantity or not), saved after that answer as "Label: answer" lines in the same column and split again in the review modal; the public form's Specifications / purpose is a fixed list (`request-purposes.ts`, required). It no longer asks for a description or an office; `documents.description` and `requester_office` hold older requests' answers, still shown to staff. Non-tourism request types are switched off (Request Types page turns them back on).

## Citizen-facing rules

- **Staff are anonymous to the public (legal).** Citizen surfaces (tracker, its live updates, Speedy, message bylines, emails) name the office, never the staff member.
- The public tracker masks email/phone. `INT-` requests are "not found" on every public surface.
- Speedy (`components/citizen/speedy*`, `lib/domain/ai/*`) answers from the FAQ (`site-faq.ts`) and the request; staff replies are always labelled as staff, never as the bot. The citizen thread opens only after they confirm the email/mobile on file.

## Internal requests (`INT-`, office to office)

**The filer chooses the route** with a toggle on the filing form (`lib/domain/internal-route-plan.ts`, `RouteMode`):
- **Through Action Mamamayan and the Mayor** (default, `ROUTE_THROUGH`): no destination is picked. `MANDATORY_ROUTE_CODES = ['AM', 'OM']` are queued at filing (first hop current, the rest pending); Action Mamamayan filing skips its own place, the Office of the Mayor always keeps its hop. When OM approves, nothing is queued after it, so it **chooses the next office** (and, for a soft copy, the person who receives it).
- **Straight to an office** (`ROUTE_DIRECT`): the filer picks any office (the Office of the Mayor included; Action Mamamayan never) and, for a soft copy, its recipient; only that hop is queued.

Past the queued route, whichever office holds it may pass it on (Approve → choose the next office) or mark it Done (`internal-steps.complete` refuses while a hop is still queued). A resent revision takes the place of the first waiting hop. Requests filed before this keep their old route. The Office of the City Administrator (`CADM`) is one of the offices (`seed-departments.mjs`).

**RECEIVED stamp (optional, at approval):** approving is also how an office passes a request on, so the Approve card offers *Stamp the file RECEIVED* (unticked by default); the approver ticks it and drags it onto the newest image/PDF (`stamp-placer.tsx`). `office-stamp.ts` copies the offices' rubber stamp — square box, office name, large RECEIVED, `BY: ____` and `DATE: ____ TIME ____` lines, dark ink with no background — and fills the lines in pen blue: the hop's **frozen e-signature** and printed name, the date and the time. It is drawn on a **new** attachment (`…-office-stamp-{stepId}-{CODE}.ext`), so earlier copies and stamps stay; a failed stamp never blocks the approval. Keep `OFFICE_STAMP_ASPECT` and the placer's `ASPECT` equal.

Hard copy (a folder each office scans in with the camera) vs soft copy (a named recipient receives it by scanning its QR on screen). Anyone at the holding office may scan a paper folder in; only the office's supervisor or a soft copy's named recipient decides (approve / return / deny / complete). Returned requests are resent or withdrawn by the filing office. Logic in `internal-*.ts`, `custody.ts`, `request-step.ts`; manual test cases in `TESTING-INTERNAL-PROCESS.md`.

**Office hierarchy (review levels inside an office):** each office may define ranks (`department_ranks`, on the `/hierarchy` page, which has no sidebar tab or link; managed by the office's Supervisor for their own office, or a super admin for any; `office-hierarchy.ts`) and give staff one (`users.department_rank_id`; only staff hold ranks — it is cleared when someone changes office or role). A rank with `reviews_internal` is a **review level**: once the office has received an internal request, the levels review it lowest first, each recommending approve / return / deny and e-signing (`internal-steps.signReview`, records in `request_step_reviews`). A recommendation is advice and never moves the request. The **Head of Department** (anyone at the office with `act on internal requests`, i.e. `isOfficeHead`) is above every rank, is never ranked, and may decide at any point — the unsigned levels are then recorded `bypassed`. Anyone else who may decide (a soft copy's named recipient) waits until every level has signed. A level nobody holds is passed over. The plan is read live from the office's ranks while the hop is open (`office-review.ts`; client-safe labels in `office-review-kinds.ts`); an office with no ranks works as before.

## Working branch

Commit only when asked. The team works on `main` (it absorbed `biddyblas`).
