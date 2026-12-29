export type FloorRole = 'planner' | 'supervisor' | 'operator' | 'head';
export type FloorLanding = 'dashboard' | 'machine' | 'floor';

export interface SectionRow {
  id: string;
  code: string;
  name: string;
  position: number;
  active?: boolean;
}

export interface ResourceRow {
  id: string;
  code: string;
  name: string;
  machine_count: number;
  section_id?: string | null;
}

export interface Lane {
  id: string;
  name: string;
  resourceId: string;
  resourceCode: string;
  machine: number;
  sectionId: string | null;
  sectionCode: string | null;
  sectionName: string | null;
  sectionPosition: number | null;
  order: (string | number)[];
}

export interface FloorAccess {
  role: FloorRole | null;
  landing: FloorLanding | null;
  readOnly: boolean;
  section: SectionRow | null;
  lanes: Lane[];
  problem: string | null;
}

export interface SectionReadiness {
  sections: (SectionRow & { lanes: number })[];
  lanes: number;
  placedLanes: number;
  unplacedResources: string[];
  empty: string[];
}

export function floorRole(permissions: Iterable<string> | Set<string>): FloorRole | null;
export function landingView(role: FloorRole | null): FloorLanding | null;
export function landingScreen(permissions: Iterable<string> | Set<string>): string | null;
export function readOnlyFloor(role: FloorRole | null): boolean;
export function orderedSections(sections: SectionRow[]): SectionRow[];
export function sectionProblems(sections: SectionRow[]): string[];
export function lanes(resources: ResourceRow[], sections?: SectionRow[]): Lane[];
export function visibleLanes(
  lanes: Lane[],
  options?: { role?: FloorRole | null; sectionId?: string | null },
): Lane[];
export function floorAccess(input?: {
  permissions?: Iterable<string> | Set<string>;
  posting?: { section_id?: string | null } | null;
  sections?: SectionRow[];
  resources?: ResourceRow[];
}): FloorAccess;
export function sectionReadiness(input?: {
  sections?: SectionRow[];
  resources?: ResourceRow[];
}): SectionReadiness;
