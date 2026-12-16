import type { JobSummary, PlantAxis, ShiftWindow } from '../engines/shift.d.mts';
import type { HandoverResult } from '../engines/handover.d.mts';

export type CarriedNote = HandoverResult['totals'] & {
  shift?: { date: string; name: string } | null;
  sentences: string[];
};

export function plantShifts(db: any, siteId: string): Promise<any[]>;
export function publishedRun(db: any, siteId: string): Promise<any | null>;
export function runAxis(db: any, runId: string, siteId: string): Promise<PlantAxis | null>;
export function runOperations(db: any, runId: string, siteId: string): Promise<any[]>;
export function runOrders(db: any, runId: string, siteId: string): Promise<any[]>;
export function shiftBoard(
  db: any,
  siteId: string,
  input?: { date?: string | null; sequence?: number | string | null },
): Promise<{
  run: any | null;
  shifts: any[];
  latest: any | null;
  window: ShiftWindow | null;
  problems: string[];
  preview: JobSummary | null;
  carried: CarriedNote | null;
}>;
export function previousShift(
  db: any,
  siteId: string,
  input: { date: string; sequence: number | string },
): Promise<{
  approval: any | null;
  jobs: any[];
  totals: Map<string, { good: number; reject: number }>;
}>;
export function latestApproval(db: any, siteId: string): Promise<any | null>;
export function listApprovals(db: any, siteId: string, limit?: number): Promise<any[]>;
export function approvalDetail(
  db: any,
  approvalId: string,
): Promise<{ approval: any; jobs: any[] } | null>;
export function approveShift(
  db: any,
  actor: any,
  siteId: string,
  input: { date: string; sequence: number | string },
): Promise<
  | { problems: string[] }
  | {
      id: string;
      revision: number;
      summary: JobSummary;
      window: ShiftWindow;
      carried: CarriedNote;
    }
>;
