// AV-13.4 (step 3) which paper a re-plan made wrong.
//
// Pure rules. The input is the same thing twice -- `buildSlips()` of the current revision and of
// the one before it -- because the only honest way to say "this slip is out of date" is to
// compare what the slip would say now with what it said then.
//
// The comparison is deliberately narrow. A slip carries a lot, a quantity and a route; it has
// never carried a machine number or a time. So a lot that moved to the machine next door needs no
// new paper, however much the plan moved underneath it, and telling the floor to reprint it would
// teach them that reprints mean nothing. Three things do change paper, and they are the three a
// re-plan can cause.

const quantityOf = (slip) => Number(slip?.quantity ?? 0);

// What the paper has to say differently now. One entry per lot, never two.
//
// `previous` is null when there is no earlier revision of this shift. That is not "everything is
// new": the first revision's slips are an ordinary first printing, which AV-13.2 draws and
// records nothing for, and nobody is holding paper that it overtook.
export function paperChanges(current = [], previous = null) {
  if (!Array.isArray(previous)) return [];
  const was = new Map(previous.map((s) => [s.lotId, s]));
  const now = new Map(current.map((s) => [s.lotId, s]));
  const changes = [];
  for (const slip of current) {
    const old = was.get(slip.lotId);
    if (!old)
      changes.push({
        lotId: slip.lotId,
        parentLot: slip.parentLot,
        segment: slip.segment === true,
        kind: 'new',
        wasQuantity: null,
        nowQuantity: quantityOf(slip),
        route: slip.route,
      });
    else if (quantityOf(old) !== quantityOf(slip))
      changes.push({
        lotId: slip.lotId,
        parentLot: slip.parentLot,
        segment: slip.segment === true,
        kind: 'quantity',
        wasQuantity: quantityOf(old),
        nowQuantity: quantityOf(slip),
        route: slip.route,
      });
    else if (String(old.route ?? '') !== String(slip.route ?? ''))
      changes.push({
        lotId: slip.lotId,
        parentLot: slip.parentLot,
        segment: slip.segment === true,
        kind: 'route',
        wasQuantity: quantityOf(old),
        nowQuantity: quantityOf(slip),
        route: slip.route,
      });
  }
  // Paper that is now for nothing. There is no slip to print here -- somebody has to go and take
  // the old one off the floor, and that is what recording it says happened.
  for (const old of previous)
    if (!now.has(old.lotId))
      changes.push({
        lotId: old.lotId,
        parentLot: old.parentLot,
        segment: old.segment === true,
        kind: 'withdrawn',
        wasQuantity: quantityOf(old),
        nowQuantity: null,
        route: old.route,
      });
  return changes.sort((a, b) => a.lotId.localeCompare(b.lotId));
}

// What is still outstanding: a change whose reissue has not been recorded against this revision.
export function toReissue(changes = [], recorded = []) {
  const done = new Set(recorded.map((r) => r.lot_id ?? r.lotId));
  return changes.filter((c) => !done.has(c.lotId));
}

// Said to whoever is holding the printer. Each sentence names what to do with paper, because
// that is the only thing anybody can act on here.
export function reprintSentence(change) {
  switch (change?.kind) {
    case 'new':
      return change.segment
        ? `New slip: ${change.lotId} is the remainder of ${change.parentLot}, ${change.nowQuantity} to make.`
        : `New slip: ${change.lotId}, ${change.nowQuantity} to make.`;
    case 'quantity':
      return `Replace the slip for ${change.lotId}: it says ${change.wasQuantity}, the plan now says ${change.nowQuantity}.`;
    case 'route':
      return `Replace the slip for ${change.lotId}: its route has changed to ${change.route}.`;
    case 'withdrawn':
      return `Collect the slip for ${change.lotId}: this revision has no such lot. Nothing to print.`;
    default:
      return '';
  }
}

export function reprintSummary(changes = []) {
  return {
    total: changes.length,
    toPrint: changes.filter((c) => c.kind !== 'withdrawn').length,
    toCollect: changes.filter((c) => c.kind === 'withdrawn').length,
  };
}
