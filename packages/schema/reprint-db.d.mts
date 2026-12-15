export function revisionPair(db: any, siteId: string): Promise<{ current: any; previous: any }>;
export function reprintPreview(db: any, siteId: string): Promise<any>;
export function recordReprints(
  db: any,
  actor: any,
  siteId: string,
  lotIds?: string[],
): Promise<any>;
