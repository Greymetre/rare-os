import type { ShiftJob } from './shift.d.mts';
import type { ShiftJobRow } from './report.d.mts';

export interface OpenOperation {
  parentLot: string;
  sequence: number;
  operationCode: string;
  resourceId: string;
  machine: number;
  lots: string[];
  planned: number;
  made: number;
  open: number;
}

export interface DroppedJob {
  lotId: string;
  sequence: number;
  operationCode: string;
  was: number;
  made: number;
}

export interface ReducedJob {
  lotId: string;
  sequence: number;
  operationCode: string;
  was: number;
  now: number;
  made: number;
}

export interface HandoverResult {
  jobs: ShiftJob[];
  dropped: DroppedJob[];
  reduced: ReducedJob[];
  missing: OpenOperation[];
  totals: {
    planned: number;
    kept: number;
    dropped: number;
    reduced: number;
    missing: number;
    missingQuantity: number;
  };
}

export function madeLastShift(
  jobs?: ShiftJobRow[],
  totals?: Map<string, { good: number; reject: number }>,
): Map<string, number>;

export function openLastShift(
  jobs?: ShiftJobRow[],
  totals?: Map<string, { good: number; reject: number }>,
): OpenOperation[];

export function handover(input?: {
  jobs?: ShiftJob[];
  before?: ShiftJobRow[];
  totals?: Map<string, { good: number; reject: number }>;
}): HandoverResult;

export function handoverSentences(result?: HandoverResult | null): string[];
