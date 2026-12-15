export function reportedEvents(db: any, approvalIds: string[]): Promise<number>;
export function requestRows(
  db: any,
  siteId: string,
  options?: { open?: boolean; limit?: number },
): Promise<any[]>;
export function requestRow(db: any, siteId: string, requestId: string): Promise<any | undefined>;
export function raiseReplan(
  db: any,
  actor: any,
  siteId: string,
  input: { downtimeEventId: string; approval: any },
): Promise<any>;
export function proposalFor(
  db: any,
  siteId: string,
  requestId: string,
  options?: { now?: Date | string | number },
): Promise<any | null>;
export function acceptProposal(
  db: any,
  actor: any,
  siteId: string,
  requestId: string,
  input: { revision: number | string; events: number | string },
): Promise<any>;
export function dismissRequest(
  db: any,
  actor: any,
  siteId: string,
  requestId: string,
  reason: string,
): Promise<any>;
