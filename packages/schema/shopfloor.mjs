// Field rules for the shop floor (AV-13). Pure: the section form and any later CSV import of
// sections share them.
import { validateFields } from './masters.mjs';

export const SECTION_FIELDS = [
  { name: 'code', label: 'Section code', type: 'code', required: true, immutable: true },
  { name: 'name', label: 'Name', type: 'text', required: true, max: 120 },
  // The route order the sections appear in, lowest first. Gaps are allowed and useful: leaving
  // 10, 20, 30 means a new section can be put between two without renumbering the plant.
  { name: 'position', label: 'Route position', type: 'int', required: true, min: 1, max: 99 },
];

export function validateSection(raw) {
  return validateFields(SECTION_FIELDS, raw);
}
