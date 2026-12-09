import type { FloorAccess } from '../engines/shopfloor.d.mts';

type Problem = { column: string; message: string };

export function listSections(db: any, siteId: string): Promise<any>;
export function sectionDetail(db: any, sectionId: string): Promise<any | null>;
export function checkSection(
  db: any,
  siteId: string,
  value: any,
  existing?: any | null,
): Promise<Problem[]>;
export function writeSection(
  db: any,
  tenantId: string,
  siteId: string,
  value: any,
  old?: any | null,
  active?: boolean,
): Promise<string>;
export function sectionInUse(
  db: any,
  sectionId: string,
): Promise<{ resources: string[]; people: number }>;
export function assignResourceSection(
  db: any,
  siteId: string,
  resourceId: string,
  sectionId: string | null,
): Promise<{ resource: any; errors: Problem[] } | null>;
export function listPostings(db: any, siteId: string): Promise<any[]>;
export function writePosting(
  db: any,
  tenantId: string,
  input: { siteId: string; userId: string; sectionId: string; postedBy?: string | null },
): Promise<{ errors: Problem[]; user?: any; section?: any }>;
export function removePosting(db: any, siteId: string, userId: string): Promise<boolean>;
export function floorFor(
  db: any,
  input: { siteId: string; actorId?: string | null; permissions: Iterable<string> },
): Promise<FloorAccess>;
export function shopfloorReadiness(
  db: any,
  siteId: string,
): Promise<{ key: string; title: string; status: string; detail: string }>;
