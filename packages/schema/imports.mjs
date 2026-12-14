// Shared by the API (upload checks) and the worker (row validation) so both apply identical rules.
import { MASTER_KINDS, validateFields, validateMaster } from './masters.mjs';
import { GROUPED_IMPORTS, RESOURCE_FIELDS, validateResource } from './plant-model.mjs';
import { BUFFER_SETTING_FIELDS, validateBufferSetting } from './buffers.mjs';
import {
  DEMAND_HISTORY_FIELDS,
  MOVEMENT_FIELDS,
  ORDER_IMPORTS,
  PRODUCTION_ORDER_FIELDS,
  STOCK_LOCATION_FIELDS,
  validateDemandHistory,
  validateMovement,
  validateProductionOrder,
  validateStockLocation,
} from './demand-stock.mjs';

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 50000;

class CsvError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// RFC 4180 style: quoted fields, escaped quotes, commas/newlines inside quotes, CRLF, UTF-8 BOM.
export function parseCsv(input, { maxRows = MAX_IMPORT_ROWS } = {}) {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const records = [];
  let field = '',
    record = [],
    quoted = false,
    line = 1,
    recordLine = 1,
    i = 0;
  const pushRecord = () => {
    record.push(field);
    if (!(record.length === 1 && record[0] === ''))
      records.push({ line: recordLine, values: record });
    if (records.length > maxRows + 1)
      throw new CsvError(
        'TOO_MANY_ROWS',
        `The file has more than ${maxRows.toLocaleString('en-IN')} data rows. Split it into smaller files.`,
      );
    field = '';
    record = [];
  };
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else {
        if (c === '\n') line++;
        field += c;
      }
      i++;
      continue;
    }
    if (c === '"') {
      if (field !== '')
        throw new CsvError('INVALID_CSV', `Line ${line}: a quote can only start a field.`);
      quoted = true;
    } else if (c === ',') {
      record.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      pushRecord();
      if (c === '\r' && text[i + 1] === '\n') i++;
      line++;
      recordLine = line;
    } else field += c;
    i++;
  }
  if (quoted)
    throw new CsvError('INVALID_CSV', `Line ${recordLine}: a quoted field is not closed.`);
  if (field !== '' || record.length) pushRecord();
  return records;
}

// Neutralise spreadsheet formulas when users open exported files (CSV injection).
function cell(value) {
  let v = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;
  return /[",\r\n]/.test(v) ? '"' + v.replaceAll('"', '""') + '"' : v;
}
export function toCsv(rows) {
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

const controlChars = /[\x00-\x1f\x7f]/;

export const IMPORT_KINDS = {
  units: {
    label: 'Units of measure',
    permission: 'masters.manage',
    columns: ['code', 'name', 'decimals'],
    example: [
      ['NOS', 'Numbers', '0'],
      ['KG', 'Kilogram', '3'],
    ],
    // Returns normalised values plus field-level errors; never throws for bad user data.
    validate(raw) {
      const errors = [];
      const code = (raw.code ?? '').trim().toUpperCase();
      const name = (raw.name ?? '').trim();
      const decimalsText = (raw.decimals ?? '').trim();
      if (!code) errors.push({ column: 'code', message: 'Code is required.' });
      else if (!/^[A-Z0-9][A-Z0-9_.-]{0,19}$/.test(code))
        errors.push({
          column: 'code',
          message: 'Code must be 1-20 letters, numbers, dot, hyphen or underscore.',
        });
      if (!name) errors.push({ column: 'name', message: 'Name is required.' });
      else if (name.length > 60 || controlChars.test(name))
        errors.push({
          column: 'name',
          message: 'Name must be 1-60 characters without line breaks.',
        });
      let decimals = 0;
      if (decimalsText !== '') {
        decimals = Number(decimalsText);
        if (!/^\d$/.test(decimalsText) || decimals > 6)
          errors.push({
            column: 'decimals',
            message: 'Decimals must be a whole number from 0 to 6.',
          });
      }
      return { value: { code, name, decimals }, errors };
    },
    key: (value) => value.code.toLowerCase(),
  },
};

const EXAMPLES = {
  items: [
    ['RM-STEEL', 'Steel sheet 2mm', 'RM', 'BUY', 'KG', 'Metals', '82.50', 'runner'],
    ['FG-PUMP-01', 'Pump assembly', 'FG', 'MAKE', 'NOS', 'Pumps', '4200', 'runner'],
  ],
  suppliers: [['SUP-01', 'Shree Metals', '14', 'orders@example.com', '+91 98765 43210']],
  customers: [
    ['CUST-01', 'Prime Distributors', 'DISTRIBUTOR', 'buy@example.com', '022 4000 1000', 'Mumbai'],
  ],
  item_suppliers: [['RM-STEEL', 'SUP-01', 'SM-2MM', 'KG', '', '500', '50', 'yes']],
  unit_conversions: [['BOX', 'NOS', '12', '']],
  territories: [
    ['EAST', 'East zone', ''],
    ['EAST-T1', 'Kolkata city', 'EAST'],
  ],
  rep_grades: [
    ['SO', 'Sales Officer', '1'],
    ['ASM', 'Area Sales Manager', '3'],
  ],
  // One row per kind, so a plant writing its own list can see what each is answering.
  shopfloor_reasons: [
    ['SEQ_RUSH', 'Rush order approved', 'sequence'],
    ['REJ_STITCH', 'Stitch defect', 'reject'],
    ['DOWN_ELECTRICAL', 'Electrical fault', 'down'],
  ],
  // The login column is the email the rep signs in with. Leave it blank until there is a login.
  field_reps: [
    [
      'FS-1',
      'Kiran Patil',
      'SO',
      'EAST-T1',
      '',
      'kiran@example.com',
      '+91 98765 43210',
      '2024-04-01',
      'Rohtak',
      'DAY',
    ],
  ],
  work_types: [
    ['FIELD', 'Field working', 'yes', 'yes'],
    ['OFFICE', 'Office day', 'no', 'yes'],
    ['PERSONAL', 'Personal day', 'no', 'no'],
  ],
  shifts: [
    ['DAY', 'General shift', '09:30', '18:00', '10', '240', '60', 'SUN'],
    ['NIGHT', 'Night shift', '22:00', '06:00', '15', '240', '60', 'SAT,SUN'],
  ],
  leave_types: [
    ['CL', 'Casual leave', 'yes', '12', 'no', 'yes', 'no'],
    ['LWP', 'Leave without pay', 'no', '0', 'no', 'yes', 'no'],
    // The comp-off type: no annual quota, because every day in it is earned by working a
    // holiday or a weekly off. Only one type a company may carry the flag.
    ['CO', 'Comp-off', 'yes', '0', 'no', 'yes', 'yes'],
  ],
  holidays: [
    ['2026-01-26', 'Republic Day', 'NATIONAL', ''],
    ['2026-04-15', 'Poila Boishakh', 'REGIONAL', 'EAST-T1'],
  ],
  // RCH-1: the six types of the 27-Oct handover, with its own check-in radius (AS-R43) and hold
  // days (AS-R44). Visits a month is a starting point for the domain owner to set in Setup.
  customer_types: [
    [
      'DIST',
      'Distributor',
      '1',
      'DIST',
      'yes',
      '100',
      '15',
      '4',
      'yes',
      'yes',
      'yes',
      'ERP',
      '',
      '30',
      '30',
      'no',
    ],
    [
      'KEY',
      'Key account',
      '1',
      'KEY',
      'yes',
      '150',
      '20',
      '2',
      'no',
      'yes',
      'yes',
      'ERP',
      '',
      '15',
      '15',
      'no',
    ],
    [
      'DLR',
      'Dealer',
      '2',
      'DLR',
      'yes',
      '75',
      '10',
      '2',
      'yes',
      'no',
      'no',
      'DISTRIBUTOR',
      '',
      '',
      '',
      'no',
    ],
    [
      'RET',
      'Retailer',
      '3',
      'RET',
      'yes',
      '75',
      '5',
      '1',
      'yes',
      'no',
      'no',
      'DISTRIBUTOR',
      '',
      '',
      '',
      'no',
    ],
    [
      'INST',
      'Institution',
      '2',
      'INST',
      'yes',
      '200',
      '20',
      '1',
      'no',
      'yes',
      'yes',
      'ERP',
      '',
      '60',
      '60',
      'no',
    ],
    [
      'INF',
      'Influencer',
      '4',
      'INF',
      'no',
      '200',
      '5',
      '1',
      'no',
      'no',
      'no',
      'NONE',
      '',
      '',
      '',
      'yes',
    ],
  ],
  customer_form_fields: [
    ['trade_name', 'Trade name', 'text', 'Identity', '10', '', 'The name on the board', ''],
    ['gstin', 'GSTIN', 'gstin', 'Statutory', '20', '', '', ''],
    ['shop_type', 'Shop type', 'select', 'Identity', '30', 'Exclusive|Multi-brand|General', '', ''],
    ['owner_phone', 'Owner phone', 'phone', 'Contact', '40', '', '', ''],
  ],
  customer_form_rules: [
    ['DIST', 'gstin', 'R', ''],
    ['RET', 'gstin', 'O', ''],
    ['INF', 'gstin', 'X', ''],
  ],
  beats: [
    ['EAST-B1', 'Kolkata north round', 'EAST-T1', 'WEEKLY', 'MON,THU', 'ALL'],
    ['EAST-B2', 'Howrah round', 'EAST-T1', 'FORTNIGHTLY', 'TUE', 'ODD'],
  ],
  beat_assignments: [['EAST-B1', 'FS-1', '2026-04-01', '']],
  // RCH-4: the questions a rep answers on the way out of a shop.
  visit_form_fields: [
    ['shelf_share', 'Shelf share %', 'number', 'Shelf', '10', '', 'Our share of the fixture', ''],
    ['competitor', 'Competitor seen', 'text', 'Shelf', '20', '', '', ''],
    ['stock_out', 'Stock out today', 'bool', 'Shelf', '30', '', '', 'no'],
    [
      'next_action',
      'Next action',
      'select',
      'Close',
      '40',
      'Order|Sample|Collect|None',
      '',
      'None',
    ],
  ],
  visit_form_rules: [
    ['RET', 'shelf_share', 'R', ''],
    ['RET', 'stock_out', 'R', ''],
    ['DIST', 'next_action', 'R', 'What happens next'],
  ],
  // RCH-5: the paperwork a type asks for, what it pays, and the slabs a quantity earns.
  // RCH-6: the client's own categories, from question 9 of the milestone plan.
  expense_categories: [
    ['KM', 'Travel by road', 'KM', ''],
    ['DA', 'Daily allowance', 'DAILY', ''],
    ['STAY', 'Lodging', 'NIGHTLY', '200'],
    ['PHONE', 'Phone bill', 'ACTUAL', '200'],
  ],
  kyc_types: [
    ['GSTIN', 'GST certificate', 'gstin', ''],
    ['PAN', 'PAN card', 'pan', ''],
    ['SHOP', 'Shop photo', 'none', '24'],
  ],
  kyc_rules: [
    ['DIST', 'GSTIN', 'R'],
    ['DIST', 'PAN', 'R'],
    ['RET', 'SHOP', 'O'],
  ],
  price_list_items: [
    ['RET', 'FG-CHAIR', '1150.0000', '18.00', '2026-04-01', ''],
    ['DIST', 'FG-CHAIR', '1020.0000', '18.00', '2026-04-01', ''],
  ],
  // Three of the handover's fourteen. The whole list is what the demo seeder lays down; this is
  // a template somebody fills in, so it shows one field objective, one desk one, and one that
  // belongs on both.
  tour_objectives: [
    ['OBJ-RETAIL', 'Retailer visit', 'yes', 'no', '10'],
    ['OBJ-REVIEW', 'Monthly review meeting', 'no', 'yes', '110'],
    ['OBJ-OTHER', 'Others', 'yes', 'yes', '140'],
  ],
  trade_schemes: [
    ['S-CHAIR-10', '10 chairs, 5% off', 'FG-CHAIR', '10', '5.00', '0', '2026-04-01', ''],
    ['S-CHAIR-50', '50 chairs, 8% and 2 free', 'FG-CHAIR', '50', '8.00', '2', '2026-04-01', ''],
  ],
};

for (const [kind, def] of Object.entries(MASTER_KINDS))
  IMPORT_KINDS[kind] = {
    label: def.label,
    permission: def.permission,
    columns: def.fields.map((f) => f.name),
    example: EXAMPLES[kind],
    validate: (raw) => validateMaster(kind, raw),
    key: def.key,
  };

IMPORT_KINDS.resources = {
  label: 'Resources',
  permission: 'masters.manage',
  plantScoped: true,
  columns: RESOURCE_FIELDS.map((f) => f.name),
  example: [
    ['PLANT-1', 'S1', 'Prep', 'MACHINE', '2', '100', '10', '', ''],
    ['PLANT-1', 'S3', 'Assembly', 'LINE', '1', '95', '20', '', '40'],
  ],
  validate: validateResource,
  key: (v) => `${v.plant.toLowerCase()}|${v.code.toLowerCase()}`,
};

// One CSV row per BOM line / routing operation; rows of the same document are grouped by the worker.
for (const [kind, def] of Object.entries(GROUPED_IMPORTS)) {
  const fields = [...def.headerFields, ...def.lineFields];
  IMPORT_KINDS[kind] = {
    label: def.label,
    permission: 'masters.manage',
    plantScoped: kind === 'routings',
    grouped: true,
    columns: fields.map((f) => f.name),
    example: def.example,
    validate: (raw) => validateFields(fields, raw),
    // A component may repeat on several BOM lines (SAP source BOMs do); each line counts once.
    key:
      kind === 'boms'
        ? null
        : (v) =>
            `${v.plant.toLowerCase()}|${v.item.toLowerCase()}|${v.revision.toLowerCase()}|${v.sequence}`,
  };
}

IMPORT_KINDS.stock_locations = {
  label: 'Stock locations',
  permission: 'masters.manage',
  plantScoped: true,
  columns: STOCK_LOCATION_FIELDS.map((f) => f.name),
  example: [
    ['PLANT-1', 'RM-STORE', 'Raw material store', 'STORES', 'yes'],
    ['PLANT-1', 'QC-HOLD', 'Quality hold', 'QUARANTINE', 'no'],
  ],
  validate: validateStockLocation,
  key: (v) => `${v.plant.toLowerCase()}|${v.code.toLowerCase()}`,
  duplicate: (v) => `Duplicate location ${v.code} in plant ${v.plant}`,
};

// Movements are posted in file order; duplicates are caught by external reference in the database layer.
IMPORT_KINDS.stock_movements = {
  label: 'Stock movements',
  permission: 'inventory.move',
  // Opening stock and adjustments alone may be imported with the adjust permission.
  alsoAllowed: ['inventory.adjust'],
  plantScoped: true,
  columns: MOVEMENT_FIELDS.map((f) => f.name),
  example: [
    [
      'PLANT-1',
      'RM-STORE',
      'RM-STEEL',
      'OPENING',
      '1250.5',
      '',
      '2026-09-01',
      'Stock count',
      '',
      'OPEN-RM-STEEL',
    ],
    [
      'PLANT-1',
      'RM-STORE',
      'RM-STEEL',
      'ISSUE',
      '100',
      '',
      '2026-09-02',
      'WO-1001',
      '',
      'ISS-000451',
    ],
  ],
  validate: (raw) => validateMovement(raw, { requireExternalRef: true }),
  key: null,
};

IMPORT_KINDS.demand_history = {
  label: 'Demand history',
  permission: 'demand.import',
  plantScoped: true,
  columns: DEMAND_HISTORY_FIELDS.map((f) => f.name),
  example: [
    ['PLANT-1', 'FG-PUMP-01', '2026-09-01', '14'],
    ['PLANT-1', 'FG-PUMP-01', '2026-09-02', '9'],
  ],
  validate: validateDemandHistory,
  key: (v) => `${v.plant.toLowerCase()}|${v.item.toLowerCase()}|${v.demand_date}`,
  duplicate: (v) => `Duplicate row for ${v.item} on ${v.demand_date} in plant ${v.plant}`,
};

IMPORT_KINDS.production_orders = {
  label: 'Production orders',
  permission: 'orders.create',
  plantScoped: true,
  columns: PRODUCTION_ORDER_FIELDS.map((f) => f.name),
  example: [
    ['PLANT-1', 'WO-15625002', 'FG-PUMP-01', '10', '2026-09-21', '2026-09-22', 'PCMT', 'SAP COOIS'],
    ['PLANT-1', 'WO-15625004', 'FG-PUMP-02', '8', '', '2026-09-23', '', ''],
  ],
  validate: validateProductionOrder,
  key: (v) => `${v.plant.toLowerCase()}|${v.order_no.toLowerCase()}`,
  duplicate: (v) => `Duplicate production order ${v.order_no} in plant ${v.plant}`,
};

for (const [kind, def] of Object.entries(ORDER_IMPORTS)) {
  const fields = [...def.headerFields, ...def.lineFields];
  const number = kind === 'sales_orders' ? 'order_no' : 'po_no';
  IMPORT_KINDS[kind] = {
    label: def.label,
    permission: def.permission,
    plantScoped: true,
    grouped: true,
    columns: fields.map((f) => f.name),
    example: def.example,
    validate: (raw) => validateFields(fields, raw),
    key: (v) => `${v[number].toLowerCase()}|${v.line_no}`,
    duplicate: (v) => `Duplicate line ${v.line_no} for ${v[number]}`,
  };
}

IMPORT_KINDS.buffer_settings = {
  label: 'Buffer settings',
  permission: 'buffers.manage',
  plantScoped: true,
  columns: BUFFER_SETTING_FIELDS.map((f) => f.name),
  example: [
    ['PLANT-1', 'RM-STEEL', 'BUFFER', 'BP-RM-SHORT', '', '', ''],
    ['PLANT-1', 'FG-PUMP-01', 'BUFFER', 'BP-FG', '4', '', '120'],
    ['PLANT-1', 'FG-SPECIAL', 'MTO', '', '', '', ''],
  ],
  validate: validateBufferSetting,
  key: (v) => `${v.plant.toLowerCase()}|${v.item.toLowerCase()}`,
  duplicate: (v) => `Duplicate row for ${v.item} in plant ${v.plant}`,
};

export function importKind(kind) {
  return Object.hasOwn(IMPORT_KINDS, kind) ? IMPORT_KINDS[kind] : null;
}

export function templateCsv(kind) {
  const def = importKind(kind);
  return toCsv([def.columns, ...def.example]);
}

// Header must match exactly (case/space-insensitive) so columns can never be silently shifted.
export function readImport(kind, text) {
  const def = importKind(kind);
  if (!def) throw new CsvError('UNKNOWN_IMPORT', 'This import type is not available.');
  if (typeof text !== 'string' || !text.trim())
    throw new CsvError('EMPTY_FILE', 'The file is empty. Download the template and add rows.');
  if (/[\u0000\uFFFD]/.test(text))
    throw new CsvError('INVALID_ENCODING', 'Save the file as CSV UTF-8 and upload again.');
  const records = parseCsv(text);
  const header = (records[0]?.values ?? []).map((h) => h.trim().toLowerCase());
  if (header.join(',') !== def.columns.join(','))
    throw new CsvError(
      'INVALID_HEADER',
      `The first row must be exactly: ${def.columns.join(', ')}. Download the template to start.`,
    );
  // Undo the apostrophe our own CSV export adds before =, +, - or @ so exported files round-trip.
  const unguard = (v) => (/^'[=+\-@]/.test(v) ? v.slice(1) : v);
  for (const r of records) r.values = r.values.map(unguard);
  const rows = records.slice(1).map((r) => {
    if (r.values.length !== def.columns.length)
      return {
        line: r.line,
        data: Object.fromEntries(def.columns.map((c, i) => [c, r.values[i] ?? ''])),
        columnCountError: `Expected ${def.columns.length} columns but found ${r.values.length}.`,
      };
    return { line: r.line, data: Object.fromEntries(def.columns.map((c, i) => [c, r.values[i]])) };
  });
  if (!rows.length)
    throw new CsvError(
      'NO_ROWS',
      'The file has a header but no data rows. Add rows and upload again.',
    );
  return rows;
}

// Row validation including in-file duplicate detection; pure so it is unit tested.
export function validateRows(kind, rows) {
  const def = importKind(kind);
  const seen = new Map();
  return rows.map((row) => {
    if (row.columnCountError)
      return {
        line: row.line,
        value: row.data,
        errors: [{ column: '*', message: row.columnCountError }],
      };
    const { value, errors } = def.validate(row.data);
    if (!errors.length && def.key) {
      const key = def.key(value);
      if (seen.has(key))
        errors.push({
          column: def.columns[0],
          message: `${def.duplicate ? def.duplicate(value) : `Duplicate ${def.columns[0]} ${value[def.columns[0]]}`}; first used on line ${seen.get(key)}.`,
        });
      else seen.set(key, row.line);
    }
    return { line: row.line, value, errors };
  });
}

export { CsvError };
