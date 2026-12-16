export function shiftEntries(
  db: any,
  siteId: string,
): Promise<{ approval: any | null; events: number }>;
export function moveRequestRows(
  db: any,
  siteId: string,
  options?: { open?: boolean; limit?: number },
): Promise<any[]>;
export function moveRequestRow(
  db: any,
  siteId: string,
  requestId: string,
): Promise<any | undefined>;
export function raiseMove(
  db: any,
  actor: any,
  siteId: string,
  input: {
    approval: any;
    events: number;
    runNo: number;
    movedOrder: string;
    targetOrder: string;
    position: string;
  },
): Promise<any>;
export function moveProposalFor(db: any, siteId: string, requestId: string): Promise<any | null>;
export function acceptMove(
  db: any,
  actor: any,
  siteId: string,
  requestId: string,
  read: { revision: number | string; events: number | string; runNo: number | string },
): Promise<any>;
export function dismissMove(
  db: any,
  actor: any,
  siteId: string,
  requestId: string,
  reason: string,
): Promise<any>;
export function startedRefs(dc: any): Set<string>;
