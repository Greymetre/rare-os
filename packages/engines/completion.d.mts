export function sameQuantity(a: unknown, b: unknown): boolean;
export function lastOperation(jobs?: any[]): number | null;
export function madeOnTheFloor(jobs?: any[], entries?: any[]): number;
export function minutesOnTheFloor(sessions?: any[]): number;
export function floorCompletion(input?: { jobs?: any[]; entries?: any[]; sessions?: any[] }): {
  reported: boolean;
  lastOperation: number | null;
  operationCode: string | null;
  quantity: number;
  elapsed: number;
  entries: number;
  runs: number;
  openRuns: number;
};
export function completionProblems(input?: {
  floor?: any;
  typed?: { quantity?: unknown; elapsed?: unknown };
  ordered?: number | null;
}): string[];
export function completionFigures(input?: {
  floor?: any;
  typed?: { quantity?: unknown; elapsed?: unknown };
}): { quantity: number; elapsed: number; source: 'floor' | 'typed'; sentence: string };
