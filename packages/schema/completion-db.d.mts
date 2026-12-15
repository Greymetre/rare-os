export function floorFor(
  db: any,
  orderId: string,
): Promise<{
  reported: boolean;
  lastOperation: number | null;
  operationCode: string | null;
  quantity: number;
  elapsed: number;
  entries: number;
  runs: number;
  openRuns: number;
  openRunRows: { lotId: string; sequence: number; startedAt: string }[];
}>;
