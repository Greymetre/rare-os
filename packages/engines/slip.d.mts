export interface SlipJobRow {
  parent_lot: string;
  lot_id: string;
  sequence: number | string;
  resource_name: string;
  quantity: number | string;
  planned_start: string;
  material_released: boolean;
  item_code: string;
  item_name: string;
  item_family?: string;
  order_no: string;
  order_type?: string;
  due_date: string;
}

export interface Slip {
  lotId: string;
  parentLot: string;
  segment: boolean;
  sku: string;
  description: string;
  family: string;
  quantity: number;
  orderNo: string;
  orderType: string;
  due: string;
  route: string;
}

export const SLIPS_PER_SHEET: number;

export function slipProblems(input?: { approval?: unknown; slips?: Slip[] }): string[];
export function routeOf(jobs: SlipJobRow[], parentLot: string): string;
export function buildSlips(jobs?: SlipJobRow[]): Slip[];
export function slipSheets(slips?: Slip[], perSheet?: number): Slip[][];
export function slipFooter(approval: { revision: number | string }, printedAt: string): string;
