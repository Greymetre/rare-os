export declare const STOCK_STATES: readonly string[];
export declare const STATE_LABELS: Record<string, string>;
// RCH-11: the same answer, in the language the rep reads.
export declare function stateLabel(state: string, lang?: string): string;
export declare function isStockState(state: unknown): boolean;
export declare function reviewAnswers(
  offered: readonly any[] | null | undefined,
  answers: readonly any[] | null | undefined,
): {
  lines: { item_id: string; state: string }[];
  problems: { item_id: string; reason: string; state?: string }[];
  ok: boolean;
};
export declare function unanswered(
  offered: readonly any[] | null | undefined,
  lines: readonly any[] | null | undefined,
): string[];
export declare function summarise(
  offered: readonly any[] | null | undefined,
  lines: readonly any[] | null | undefined,
): {
  offered: number;
  answered: number;
  unanswered: number;
  kept: number;
  counts: Record<string, number>;
  out_of_stock: number;
  gaps: number;
};
export declare function gapsIn(
  offered: readonly any[] | null | undefined,
  lines: readonly any[] | null | undefined,
): { item_id: string; item: string; item_name: string }[];
