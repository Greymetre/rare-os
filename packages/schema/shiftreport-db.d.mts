export function latestConfirmation(db: any, siteId: string, approval: any): Promise<any | null>;
export function floorNow(db: any, siteId: string, options?: { now?: number }): Promise<any>;
export function shiftReportOf(db: any, siteId: string): Promise<any>;
export function confirmShift(db: any, actor: any, siteId: string, note?: string): Promise<any>;
export function confirmationHistory(db: any, siteId: string, limit?: number): Promise<any[]>;
