export interface PlanRow {
  parentLot: string;
  lotId: string;
  sequence: number;
  operationCode: string;
  resourceId: string;
  machine: number;
  productionOrderId: string;
  quantity: number;
  plannedStart: string;
  plannedFinish: string;
  materialReleased: boolean;
  gateReason: string;
  segment: boolean;
}

export interface PlanChange {
  kind: 'split' | 'moved' | 'delayed';
  lotId: string;
  segment?: string;
  sequence: number;
  operationCode: string;
  done?: number;
  remaining?: number;
  fromMachine: number;
  toMachine: number;
  was: string;
  now: string;
  minutes?: number;
}

export function rateOf(job: any): number;
export function blockedLanes(
  stops?: any[],
  machines?: Map<string, number>,
  now?: number | string,
): Map<string, number>;
export function segmentName(jobs: any[], job: any): string;
export function laneOverlaps(rows?: any[]): { first: any; second: any }[];
export function replan(input?: {
  jobs?: any[];
  totals?: Map<string, { good: number; reject: number }>;
  stops?: any[];
  machines?: Map<string, number>;
  changeovers?: Map<string, number>;
  now?: number | string | Date;
}): {
  rows: PlanRow[];
  changes: PlanChange[];
  problems: string[];
  summary: {
    jobs: number;
    split: number;
    moved: number;
    delayed: number;
    unchanged: number;
    lastFinish: string;
  };
};
