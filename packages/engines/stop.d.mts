export interface StopRow {
  id: string;
  event_no?: number | string;
  resource_id: string;
  machine: number | string | null;
  reason?: string;
  started_at?: string | null;
  expected_return_at?: string | null;
  returned_at?: string | null;
  confirmed_at?: string | null;
  confirmed_by?: string | null;
  started_by?: string | null;
  minutes?: number | string | null;
}

export const MAX_EXPECTED_MINUTES: number;
export function laneStop(
  stops?: StopRow[],
  lane?: { resourceId?: string; machine?: number | string },
): StopRow | null;
export function stopMinutes(stop: StopRow | null, now?: number | string): number;
export function plannedMinutes(stop: StopRow | null): number;
export function stopProblems(input?: {
  stops?: StopRow[];
  resourceId?: string;
  machine?: number | string | null;
  reasonCode?: string;
  expectedMinutes?: number | string;
  reasons?: { id: string; code: string; name: string; kind: string; active?: boolean }[];
}): string[];
export function confirmProblems(input?: {
  stop?: StopRow | null;
  actorId?: string | null;
}): string[];
export function returnProblems(input?: { stop?: StopRow | null }): string[];
export function openStops(
  stops?: StopRow[],
  now?: number | string,
): {
  id: string;
  eventNo: number;
  resourceId: string;
  resource: string;
  machine: number | null;
  reason: string;
  startedAt: string | null | undefined;
  expectedReturnAt: string | null | undefined;
  confirmedAt: string | null;
  confirmedBy: string;
  reportedBy: string;
  downMinutes: number;
  overdue: boolean;
}[];
