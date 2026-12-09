export const SECTION_FIELDS: any[];
export function validateSection(raw: any): {
  value: { code: string; name: string; position: number };
  errors: { column: string; message: string }[];
};
