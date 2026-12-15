export function openStopRows(db: any, siteId: string): Promise<any[]>;
export function stopRow(db: any, siteId: string, stopId: string): Promise<any | undefined>;
export function reportStop(
  db: any,
  actor: any,
  siteId: string,
  input: {
    resourceId: string;
    machine: number | string | null;
    reasonCode: string;
    minutes: number | string;
  },
  reasons?: any[],
): Promise<any>;
export function confirmStop(db: any, actor: any, siteId: string, stopId: string): Promise<any>;
export function recordReturn(
  db: any,
  actor: any,
  siteId: string,
  input: { resourceId: string; machine: number | string },
): Promise<any>;
