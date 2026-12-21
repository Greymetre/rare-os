// The Nilkamal pack's CSV reader. Shared, not copied: a second parser would be a second set of
// quoting bugs, and the pack leans on quoting hard -- `item_master.csv` alone has descriptions
// like `MATTRESS,"1905x1829x020MM"` whose commas and doubled quotes a naive split tears apart.
// Reading those columns by position with awk is exactly how a readout went wrong on 21 Dec 2026.
//
// The pack is comma-separated, quotes a field that holds a comma or a quote, and never embeds a
// newline inside a field (checked against all 15 files). A short row is padded with empty strings
// rather than refused, because `dq_flags` is empty on most rows and the exporter drops it.
import fs from 'node:fs';

export function splitCsvLine(line) {
  const out = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') ((cell += '"'), i++);
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') (out.push(cell), (cell = ''));
    else if (c !== '\r') cell += c;
  }
  out.push(cell);
  return out;
}

export function readCsv(file) {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const header = splitCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const cells = splitCsvLine(line);
    const row = {};
    header.forEach((h, i) => (row[h] = (cells[i] ?? '').trim()));
    return row;
  });
}
