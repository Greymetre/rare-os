export interface ShiftBlock {
  offset: number;
  minutes: number;
  start: number;
}

export interface PlantAxis {
  blocks: ShiftBlock[];
  dayMinutes: number;
  dayDates: string[];
}

export interface CalendarShift {
  name: string;
  sequence: number | string;
  start_time: string;
  end_time: string;
}

export interface ShiftWindow {
  date: string;
  name: string;
  sequence: number;
  startDate: string;
  startMinute: number;
  endDate: string;
  endMinute: number;
  overnight: boolean;
}

export interface ScheduleOperationRow {
  production_order_id: string;
  sequence: number | string;
  operation_code: string;
  resource_id: string;
  machine: number | string;
  start_min: number | string;
  finish_min: number | string;
}

export interface ScheduleOrderRow {
  production_order_id: string;
  order_no: string;
  quantity: number | string;
  material_check?: string | null;
}

export interface ShiftJob {
  parentLot: string;
  lotId: string;
  sequence: number;
  operationCode: string;
  resourceId: string;
  machine: number;
  productionOrderId: string;
  quantity: number;
  startDate: string;
  startMinute: number;
  finishDate: string;
  finishMinute: number;
  materialReleased: boolean;
  gateReason: string;
}

export interface JobSummary {
  jobs: number;
  lots: number;
  released: number;
  held: number;
  heldLots: string[];
  lanes: number;
}

export function gateReason(materialCheck: string | null | undefined): string;
export function released(materialCheck: string | null | undefined): boolean;
export function clockOf(
  blocks: ShiftBlock[],
  dayMinutes: number,
  minute: number,
): { day: number; minuteOfDay: number } | null;
export function stampOf(
  blocks: ShiftBlock[],
  dayMinutes: number,
  dayDates: string[],
  minute: number,
): { date: string; minuteOfDay: number } | null;
export function shiftWindow(date: string, shift: CalendarShift | null): ShiftWindow | null;
export function minutesOfClock(value: unknown): number | null;
export function nextDate(date: string): string;
export function approvalProblems(input?: {
  run?: unknown;
  shifts?: unknown[];
  operations?: unknown[];
  window?: ShiftWindow | null;
}): string[];
export function buildJobs(input?: {
  operations?: ScheduleOperationRow[];
  orders?: ScheduleOrderRow[];
  plant?: PlantAxis | null;
}): ShiftJob[];
export function laneJobs(
  jobs?: ShiftJob[],
  input?: {
    resourceId?: string;
    machine?: number | string;
    from?: string | null;
    to?: string | null;
  },
): ShiftJob[];
export function at(date: string, minuteOfDay: number): string;
export function jobSummary(jobs?: ShiftJob[]): JobSummary;
