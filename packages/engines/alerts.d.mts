export type AlertSeverity = 'DECIDE' | 'WARN' | 'WATCH';

export type Alert = {
  code: string;
  severity: AlertSeverity;
  title: string;
  detail: string;
  screen: string;
  severity_words: string;
  count?: number;
  total?: number;
  status?: string;
};

export const ALERT_SEVERITY: AlertSeverity[];
export const ALERT_KINDS: Record<
  string,
  { severity: AlertSeverity; title: string; detail: string; screen: string }
>;

export function alertsFrom(input?: {
  day?: Record<string, any> | null;
  visits?: { customer_id: string }[];
  skips?: { customer_id: string; reason?: string }[];
  queue?: { waiting?: number; blocked?: number };
  online?: boolean;
  lang?: string;
}): Alert[];

export function alertBadge(alerts?: Alert[]): number;
