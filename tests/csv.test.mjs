// The pack's CSV reader, which both the loader and the stock top-up script read through.
//
// On 21 Dec 2026 a readout of `item_master.csv` was taken with awk -F, and reported nonsense
// material types -- `1905x1829x020MM"` and the like -- because a description such as
// `MATTRESS,"1905x1829x020MM"` carries a comma inside a quoted field and column 6 is no longer
// column 6. The readout was wrong, not the data. These tests pin the reader that gets it right,
// so a "small tidy-up" of the parser cannot put that error inside the loader itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCsv, splitCsvLine } from '../scripts/nilkamal-csv.mjs';

test('a comma inside a quoted field does not start a new column', () => {
  assert.deepEqual(splitCsvLine('1116,Barjora,205552,"MATTRESS,1905x1829x020MM",KG,VERP'), [
    '1116',
    'Barjora',
    '205552',
    'MATTRESS,1905x1829x020MM',
    'KG',
    'VERP',
  ]);
});

test('a doubled quote is one quote, and the field goes on', () => {
  assert.deepEqual(splitCsvLine('a,"Size 96""x68""",b'), ['a', 'Size 96"x68"', 'b']);
});

test('an empty field stays a field', () => {
  assert.deepEqual(splitCsvLine('1111,,205552,,A2.xlsx'), ['1111', '', '205552', '', 'A2.xlsx']);
});

test('a row the exporter cut short reads as empty, not as missing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nkcsv-'));
  try {
    writeFileSync(
      join(dir, 't.csv'),
      'plant,material,dq_flags,source_file\r\n1116,205552\r\n1111,205554,TRIMMED,A2.xlsx\r\n',
    );
    const rows = readCsv(join(dir, 't.csv'));
    assert.equal(rows.length, 2, 'a trailing newline must not produce a row');
    // Reading a column the row never reached as undefined would put "undefined" in the database;
    // every caller here treats '' as "the extract did not say".
    assert.equal(rows[0].dq_flags, '');
    assert.equal(rows[0].source_file, '');
    // And the carriage return of a CRLF file is not part of the last value.
    assert.equal(rows[1].source_file, 'A2.xlsx');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('values are trimmed, including inside quotes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nkcsv-'));
  try {
    writeFileSync(join(dir, 't.csv'), 'a,b\n  1116 ,"  CENTER WRAPPER  "\n');
    const [row] = readCsv(join(dir, 't.csv'));
    assert.equal(row.a, '1116');
    assert.equal(row.b, 'CENTER WRAPPER');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
