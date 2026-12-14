import type { Slip } from '../engines/slip.d.mts';

export function slipSheet(
  db: any,
  approvalId: string,
): Promise<{
  approval: any;
  slips: Slip[];
  held: { lotId: string; reason: string }[];
  problems: string[];
} | null>;
