export type VisitStatus = 'OPEN' | 'SHORT' | 'DONE';

export type FormField = {
  field_key: string;
  label: string;
  section: string;
  order: number;
  input: string;
  help: string;
  required: boolean;
  choices: string[];
  descriptor: Record<string, unknown>;
};

export type VisitRow = {
  id?: string;
  customer_id?: string;
  customer?: string;
  customer_name?: string;
  checked_in_at: string;
  checked_out_at?: string | null;
  client_ref?: string;
  report?: Record<string, unknown>;
  out_of_fence?: boolean;
  distance_m?: number | string | null;
};

export type Verdict = {
  status: VisitStatus;
  minutes: number | null;
  missing: string[];
  report_complete: boolean;
  out_of_fence: boolean;
  distance_m: number | null;
};

export const VISIT_STATUSES: VisitStatus[];

export function fenceVerdict(input: {
  customer: { latitude?: number | string | null; longitude?: number | string | null } | null;
  at: { latitude?: number | string | null; longitude?: number | string | null } | null;
  // A shop whose type sets no radius, or a caller that has none to hand, leaves the fence
  // unmeasurable rather than breached: the function reads a non-finite limit as "no fence".
  radius: number | string | null | undefined;
}): { distance_m: number | null; out_of_fence: boolean; known: boolean };

export function duplicateOf(input: {
  candidates?: VisitRow[];
  clientRef?: string;
  at?: string;
  withinMinutes?: number | string;
}): VisitRow | null;

export function stayMinutes(checkedIn: unknown, checkedOut: unknown): number | null;
export function missingAnswers(form?: FormField[], report?: Record<string, unknown>): string[];

export function visitVerdict(input: {
  visit: VisitRow;
  form?: FormField[];
  minMinutes?: number | string;
}): Verdict;

export function daySummary(rows?: (Verdict & Record<string, unknown>)[]): {
  visits: number;
  totals: Record<string, number>;
  outOfFence: number;
  incomplete: number;
  minutes: number;
  averageMinutes: number | null;
};

export function fieldDay(input: {
  stops?: { customer_id: string; code?: string; name?: string; sequence?: number | null }[];
  visits?: (VisitRow & Verdict)[];
}): {
  stops: any[];
  done: number;
  planned: number;
  unplanned: number;
  open: any | null;
};

// RCH-11: the shop that was not called on.
export type SkipReason =
  | 'CLOSED'
  | 'OWNER_ABSENT'
  | 'NO_REQUIREMENT'
  | 'REFUSED'
  | 'UNREACHABLE'
  | 'OTHER';

export const SKIP_REASONS: readonly string[];
// Keyed loosely, like `STATE_LABELS` in `stock.d.mts`: a screen walks `SKIP_REASONS` and looks
// each one up, and a narrower key type makes that ordinary loop an error.
export const SKIP_LABELS: Record<string, string>;
// RCH-11: the same reason, in the language the rep reads.
export function skipLabel(reason: string, lang?: string): string;
export function isSkipReason(reason: unknown): boolean;

export function reviewSkip(input?: { reason?: unknown; note?: string }): {
  ok: boolean;
  problems: { field: string; reason: string }[];
};

export function roundSummary(input?: {
  stops?: { customer_id: string }[];
  visits?: { customer_id: string }[];
  skips?: { customer_id: string; reason?: string }[];
}): {
  planned: number;
  done: number;
  skipped: number;
  untouched: number;
  by_reason: Record<string, number>;
};

export const OUTLET_CLASSES: string[];
export function visitNorm(input?: {
  outletClass?: string | null;
  typeNorm?: number | string | null;
  settings?: Record<string, unknown>;
}): { norm: number | null; from: 'CLASS' | 'TYPE' | 'NONE'; outletClass: string | null };
