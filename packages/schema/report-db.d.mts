import type { LaneRow } from '../engines/report.d.mts';

export function currentApproval(db: any, siteId: string): Promise<any | null>;
export type ReportingScope = { sectionId: string | null } | null;
export function reportingScope(db: any, siteId: string, actor: any): Promise<ReportingScope>;
export function laneOutsideScope(
  db: any,
  siteId: string,
  scope: ReportingScope,
  resourceId: string,
): Promise<boolean>;
export function machinesOf(db: any, siteId: string, scope?: ReportingScope): Promise<any[]>;
export function reasonsOf(db: any, kind: string): Promise<any[]>;
export function machineBoard(
  db: any,
  siteId: string,
  lane: { resourceId: string; machine: number | string },
): Promise<{
  approval: any | null;
  lane: any | null;
  jobs: LaneRow[];
  next: LaneRow | null;
  running: any | null;
  stop: any | null;
  problems: string[];
}>;
export function reportLog(
  db: any,
  siteId: string,
): Promise<{ approval: any | null; remakes: any[]; exceptions: any[] }>;
export function checkScan(
  db: any,
  siteId: string,
  input: { resourceId: string; machine: number | string; lotId: string; reasonCode?: string },
): Promise<any>;
export function startRun(
  db: any,
  actor: any,
  siteId: string,
  input: { resourceId: string; machine: number | string; lotId: string; reasonCode?: string },
): Promise<any>;
export function endRun(
  db: any,
  actor: any,
  siteId: string,
  input: {
    resourceId: string;
    machine: number | string;
    good: number | string;
    reject: number | string;
    reasonCode?: string;
  },
): Promise<any>;
