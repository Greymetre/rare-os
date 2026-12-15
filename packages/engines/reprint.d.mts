export interface PaperChange {
  lotId: string;
  parentLot: string;
  segment: boolean;
  kind: 'new' | 'quantity' | 'route' | 'withdrawn';
  wasQuantity: number | null;
  nowQuantity: number | null;
  route: string;
}
export function paperChanges(current?: any[], previous?: any[]): PaperChange[];
export function toReissue(changes?: PaperChange[], recorded?: any[]): PaperChange[];
export function reprintSentence(change: PaperChange | null): string;
export function reprintSummary(changes?: PaperChange[]): {
  total: number;
  toPrint: number;
  toCollect: number;
};
