// Which stock extract answers for a plant and material. Pure: no database, no files, no clock.
//
// The Nilkamal pack ships two stock extracts and its own dictionary is explicit about both:
//
//   stock_all_locations.csv (A4)  "THE stock position ... Authoritative", 8,295 rows, 60 locations
//   stock_plant_mb52_..._SUPERSEDED.csv  "Superseded by A4 for stock; the demo Materials view
//                                         still uses Barjora MB52 for component stock"
//
// Both sentences are true at once. A4 is authoritative about where stock sits, but it carries no
// position for the components a mattress is built from: at Barjora its rows hold none of the 122
// components the open orders need. Reading A4 alone left every one of those components with no
// stock record, and a component with no record cannot be validated -- so on LIVE all 179
// operations of the published shift were held for materials and no lot ever reached a machine.
//
// The rule here is therefore narrow: **A4 speaks first, MB52 only fills its silences.** If A4
// names a plant and material at all, A4 owns that pair and MB52 is ignored for it, even where A4
// says zero and MB52 says a hundred -- the newer extract is allowed to say the stock is gone.
// MB52 is read only for pairs A4 never mentions.
//
// The two extracts are dated differently: MB52 is the 22-Jul plant files, the pack plans from
// 6 August. A position filled from MB52 is two weeks older than the rest of the load. The caller
// is given that count so the load can print it; it is an assumption, not a fact.
//
// A zero is an answer and is written as one. Until 23 Dec 2026 it was not: a movement could not be
// nothing, so a pair A4 reported at zero reached the database as silence, and silence is read
// everywhere in this product as "cannot validate" -- the same sentence a pair the client never sent
// gets. Migration 057 lets an OPENING be zero, so those pairs now arrive as a position that is
// known and empty. `counts.a4ZeroOnly` is still reported, because a load whose authoritative
// extract reports hundreds of pairs at zero is worth saying out loud.

const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_./-]{0,39}$/;

const text = (v) => String(v ?? '').trim();
// The raw cell, read the way this rule needs it: a blank is not a zero. Both loaders used to parse
// stock quantities with their own general-purpose `num()`, and `Number('') === 0`, so a cell the
// extract left empty arrived here as a reported zero. While a zero was dropped that cost nothing;
// now that a zero is written as a position known to be empty, it would invent the client's answer
// -- the one thing this file exists to refuse. Stock quantities are read through this and nothing
// else.
export const stockQuantity = (cell) => {
  const t = String(cell ?? '')
    .replace(/,/g, '')
    .trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};
// A missing quantity is not a zero. `null` means the extract did not say, and reading that as
// "none in stock" would be the same invention this loader exists to avoid.
const quantity = (v) => (v === null || v === undefined || text(v) === '' ? NaN : Number(v));

export function mergeStock({
  a4 = [],
  mb52 = [],
  knownPlant = () => true,
  knownItem = () => true,
} = {}) {
  const locations = [];
  const seen = new Set();
  const rows = [];
  const a4Pairs = new Set();
  const a4Positive = new Set();
  const mb52Materials = new Set();
  let a4Dropped = 0;
  let mb52Dropped = 0;

  // One location per plant and SAP storage code, whichever extract asked for it first.
  const locationOf = (plant, storageLocation) => {
    const raw = text(storageLocation);
    const code = CODE_RE.test(raw) ? raw : 'NOSLOC';
    const key = `${plant}|${code}`;
    if (!seen.has(key)) {
      seen.add(key);
      locations.push({
        plant,
        code,
        name:
          code === 'NOSLOC' ? 'Rows without a storage location' : `SAP storage location ${code}`,
      });
    }
    return code;
  };

  for (const r of a4) {
    if (!knownPlant(r.plant) || !knownItem(r.material)) {
      a4Dropped += 1;
      continue;
    }
    const qty = quantity(r.qty);
    if (!Number.isFinite(qty) || qty < 0) {
      a4Dropped += 1;
      continue;
    }
    // Having named the pair is A4's answer, even when the answer is zero.
    a4Pairs.add(`${r.plant}|${r.material}`);
    // And the zero is written, not dropped. Until migration 057 the ledger could not hold a
    // movement of nothing, so a pair reported at zero reached the database as silence and every
    // screen read it as "cannot validate" rather than "none in stock" -- the same sentence it
    // gives a pair the client never sent at all. An opening of zero says which of the two it is.
    if (qty > 0) a4Positive.add(`${r.plant}|${r.material}`);
    rows.push({
      plant: r.plant,
      location: locationOf(r.plant, r.storageLocation),
      item: r.material,
      qty,
      source: 'A4',
    });
  }

  for (const r of mb52) {
    if (!knownPlant(r.plant) || !knownItem(r.material)) {
      mb52Dropped += 1;
      continue;
    }
    if (a4Pairs.has(`${r.plant}|${r.material}`)) continue;
    const qty = quantity(r.qty);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    mb52Materials.add(r.material);
    rows.push({
      plant: r.plant,
      location: locationOf(r.plant, r.storageLocation),
      item: r.material,
      qty,
      source: 'MB52',
    });
  }

  return {
    rows,
    locations,
    counts: {
      a4Dropped,
      mb52Dropped,
      fromMb52: rows.filter((r) => r.source === 'MB52').length,
      mb52Materials: mb52Materials.size,
      a4ZeroOnly: [...a4Pairs].filter((k) => !a4Positive.has(k)).length,
      zeroRows: rows.filter((r) => r.qty === 0).length,
    },
  };
}

// Which of the merged positions a company that already holds some of them still needs.
//
// The unit here is the plant and the material, never the storage location. Stock reaches the
// database as an append-only OPENING movement, so adding a row for a pair that already has one
// does not correct the position -- it doubles it, quietly, and the planner is told there is twice
// as much foam as there is. A pack row that names a location the company has never seen is still
// the same pair, so it is skipped too: this script's job is to fill silences, not to restate.
export function positionsToAdd({ rows = [], held = new Set() } = {}) {
  return rows.filter((r) => !held.has(`${r.plant}|${r.item}`));
}
