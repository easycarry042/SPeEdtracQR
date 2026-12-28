import type { NextRequest } from 'next/server';
import { currentActor } from '@/lib/auth/actor';
import { csvResponse } from '@/lib/csv';
import { historyExportRows, historyTab } from '@/lib/domain/history';
import { forbidden } from '@/lib/file-response';
import { toDateTimeString } from '@/lib/time';

/** Port of `HistoryController@export` — the rows of History's open tab as CSV. */
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest): Promise<Response> {
  const actor = await currentActor();

  if (!actor) {
    return forbidden();
  }

  const query = request.nextUrl.searchParams;
  const tab = historyTab(query.get('tab'));
  const rows = await historyExportRows(actor, {
    tab,
    search: query.get('search') ?? undefined,
    document_type: query.get('document_type') ?? undefined,
    department: query.get('department') ?? undefined,
    filed_by: query.get('filed_by') ?? undefined,
    handler: query.get('handler') ?? undefined,
    from: query.get('from') ?? undefined,
    to: query.get('to') ?? undefined,
  });

  return csvResponse(`${tab}_requests_history.csv`, [
    ['Tracking Number', 'Document Type', 'Department', 'Citizen / Request', 'Status', 'Assignee', 'Created At', 'Completed At'],
    ...rows.map((row) => [
      row.tracking_number,
      row.document_type,
      row.department?.name ?? row.requestingDepartment?.name ?? 'N/A',
      row.citizen_name ?? row.purpose ?? 'N/A',
      row.status,
      row.assignee?.name ?? 'Unassigned',
      row.created_at ? toDateTimeString(row.created_at) : '',
      row.completed_at ? toDateTimeString(row.completed_at) : '',
    ]),
  ]);
}
