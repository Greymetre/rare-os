export interface MoveQuestion {
  movedOrder: string;
  targetOrder: string;
  position: 'before' | 'after';
  state?: 'open' | 'accepted' | 'dismissed';
}

export interface MoveBaseline {
  revision: number | string;
  events: number | string;
  runNo: number | string;
}

export const STALE: string;

export function movesAreQuestions(events: number | string): boolean;
export function resequence(
  ids: string[],
  movedOrder: string,
  targetOrder: string,
  position: string,
): string[] | null;
export function changesAnything(ids: string[], question: MoveQuestion): boolean;
export function moveProblems(input?: {
  request?: MoveQuestion | null;
  against?: MoveBaseline;
  read?: MoveBaseline | null;
  ids?: string[] | null;
  started?: Set<string> | null;
}): string[];
export function describeMove(question: MoveQuestion): string;
