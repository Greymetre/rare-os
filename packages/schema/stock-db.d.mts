export declare function checkByClientRef(db: any, clientRef: string): Promise<any>;
export declare function findStockCheck(db: any, checkId: string): Promise<any>;
export declare function checkLines(db: any, checkId: string): Promise<any[]>;
export declare function lastCheckFor(db: any, customerId: string): Promise<any>;
export declare function listStockChecks(
  db: any,
  filters: {
    customerId?: string | null;
    repId?: string | null;
    from?: string | null;
    to?: string | null;
    limit?: number;
  },
): Promise<{ items: any[]; total: number }>;
export declare function saveStockCheck(
  db: any,
  tenantId: string,
  check: {
    id: string;
    customerId: string;
    repId?: string | null;
    visitId?: string | null;
    fileId?: string | null;
    checkedOn: string;
    note?: string;
    clientRef?: string;
    lines: { item_id: string; state: string }[];
  },
): Promise<string>;
