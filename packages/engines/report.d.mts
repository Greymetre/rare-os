export interface ShiftJobRow {
  parent_lot: string;
  lot_id: string;
  sequence: number | string;
  operation_code: string;
  resource_id: string;
  machine: number | string;
  quantity: number | string;
  planned_start: string;
  material_released: boolean;
}

export interface EntryRow {
  id?: string;
  lot_id: string;
  sequence: number | string;
  good_quantity: number | string;
  reject_quantity: number | string;
  parent_lot?: string;
  operation_code?: string;
  reject_reason_name?: string;
  reported_at?: string;
  reported_by_name?: string;
}

export interface SessionRow {
  id: string;
  lot_id: string;
  sequence: number | string;
  resource_id?: string;
  machine?: number | string;
  started_at?: string;
  ended_at?: string | null;
  sequence_reason_id?: string | null;
  sequence_reason_name?: string;
  started_by_name?: string;
}

export interface ReasonRow {
  id: string;
  code: string;
  name: string;
  kind: string;
  active?: boolean;
}

export interface LaneRow {
  lotId: string;
  parentLot: string;
  sequence: number;
  operationCode: string;
  plannedQuantity: number;
  inputQuantity: number;
  open: number;
  good: number;
  reject: number;
  plannedStart: string;
  status: 'waiting' | 'running' | 'paused' | 'done';
  upstreamReady: boolean;
}

/** What one operation's own runs say about its clock. Every field is null where there is no run. */
export interface OperationTimes {
  startedAt: string | null;
  endedAt: string | null;
  minutes: number | null;
  runs: number;
  running: boolean;
}

export function operationKey(lotId: string, sequence: number | string): string;
export function tallies(entries?: EntryRow[]): Map<string, { good: number; reject: number }>;
export function reported(
  totals: Map<string, { good: number; reject: number }>,
  job: ShiftJobRow,
): number;
export function inputQuantity(jobs: ShiftJobRow[], totals: any, job: ShiftJobRow): number;
export function openQuantity(jobs: ShiftJobRow[], totals: any, job: ShiftJobRow): number;
export function isDone(jobs: ShiftJobRow[], totals: any, job: ShiftJobRow): boolean;
export function nothingToWork(jobs: ShiftJobRow[], totals: any, job: ShiftJobRow): boolean;
export function upstreamReady(jobs: ShiftJobRow[], totals: any, job: ShiftJobRow): boolean;
export function operationStatus(
  jobs: ShiftJobRow[],
  totals: any,
  job: ShiftJobRow,
  openSessions?: SessionRow[],
): LaneRow['status'];
export function laneOperations(
  jobs?: ShiftJobRow[],
  input?: { resourceId?: string; machine?: number | string },
): ShiftJobRow[];
export function runTimes(
  sessions?: SessionRow[],
): Map<
  string,
  { startedAt: string | null; endedAt: string | null; minutes: number; runs: number; open: boolean }
>;
export function timesOf(times: ReturnType<typeof runTimes>, job: ShiftJobRow): OperationTimes;
export function laneBoard(
  jobs: ShiftJobRow[],
  laneJobs: ShiftJobRow[],
  totals: any,
  openSessions?: SessionRow[],
  sessions?: SessionRow[],
): (LaneRow & OperationTimes)[];
export function nextOnLane(
  jobs: ShiftJobRow[],
  laneJobs: ShiftJobRow[],
  totals: any,
  openSessions?: SessionRow[],
): LaneRow | null;
export interface LaneNameRow {
  id: string;
  name: string;
  section_name?: string | null;
}
export function lotWhereabouts(
  jobs?: ShiftJobRow[],
  totals?: any,
  lotId?: string,
  lanes?: LaneNameRow[],
): { sequence: number; operationCode: string; lane: string; section: string } | null;
export function scanResult(input?: {
  jobs?: ShiftJobRow[];
  laneJobs?: ShiftJobRow[];
  totals?: any;
  openSessions?: SessionRow[];
  scannedLotId?: string;
  reasonCode?: string;
  reasons?: ReasonRow[];
  lanes?: LaneNameRow[];
}): {
  ok: boolean;
  message: string;
  needsReason?: boolean;
  lotId?: string;
  sequence?: number;
  sequenceReasonId?: string | null;
};
export function startProblems(input?: {
  jobs?: ShiftJobRow[];
  laneJobs?: ShiftJobRow[];
  totals?: any;
  openSessions?: SessionRow[];
  job?: ShiftJobRow | null;
}): string[];
export function endProblems(input?: {
  jobs?: ShiftJobRow[];
  totals?: any;
  job?: ShiftJobRow | null;
  session?: SessionRow | null;
  good?: number | string;
  reject?: number | string;
  reasonCode?: string;
  reasons?: ReasonRow[];
}): string[];
export function remakeRequests(entries?: EntryRow[]): {
  reportId?: string;
  lotId: string;
  parentLot?: string;
  sequence: number;
  operationCode?: string;
  quantity: number;
  reason: string;
  reportedAt?: string;
  reportedBy: string;
}[];
export function sequenceExceptions(sessions?: SessionRow[]): {
  sessionId: string;
  lotId: string;
  sequence: number;
  reason: string;
  startedAt?: string;
  startedBy: string;
}[];
