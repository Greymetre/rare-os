export const SILENT_MINUTES: number;
export function toMake(jobs: any[], totals: Map<string, any>, job: any): number;
export function operationState(
  jobs: any[],
  totals: Map<string, any>,
  job: any,
): 'completed' | 'partly_done' | 'not_started';
export function laneList(machines?: any[]): {
  resourceId: string;
  resource: string;
  section: string;
  machine: number;
}[];
export function liveFloor(input?: {
  lanes?: any[];
  jobs?: any[];
  totals?: Map<string, any>;
  sessions?: any[];
  stops?: any[];
  now?: number | string;
  entries?: any[];
  shiftStart?: string | null;
}): { lanes: any[]; counts: Record<string, number> };
export function lotProgress(input?: {
  jobs?: any[];
  totals?: Map<string, any>;
  now?: number | string;
}): { lots: any[]; counts: Record<string, number> };
export function shiftReport(input?: {
  jobs?: any[];
  totals?: Map<string, any>;
  sessions?: any[];
}): {
  rows: any[];
  held: { lotId: string; reason: string }[];
  totals: Record<string, number>;
};
export function reconciles(totals?: Record<string, number>): boolean;
export function carryOver(input?: { jobs?: any[]; totals?: Map<string, any> }): {
  rows: any[];
  totals: { operations: number; lots: number; quantity: number };
};
export function confirmationState(
  confirmation?: any,
  entries?: number,
): { state: 'none' | 'stale' | 'confirmed'; since: number };
export function confirmProblems(input?: {
  report?: any;
  confirmation?: any;
  entries?: number;
}): string[];
