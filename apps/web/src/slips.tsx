// AV-13.2 the lot slip print preview.
//
// Paper is how the plan reaches the floor. A slip carries the lot's identity in print and in a
// QR code, and in AV-13.3 the operator scans that code before a machine will start. So the only
// thing in the code is the lot ID: what the scanner reads has to be the thing the floor is
// holding, not a link, and a slip that left the building should say nothing about the plant.
//
// The preview is rendered into `document.body` rather than into the app, because printing hides
// every other child of the body. Left inside the shell it would be hidden along with it.
import { createPortal } from 'react-dom';
import { qrMatrix, qrPath, qrViewBox } from '../../../packages/engines/qr.mjs';
import { SLIPS_PER_SHEET, slipFooter, slipSheets } from '../../../packages/engines/slip.mjs';
import type { Slip } from '../../../packages/engines/slip.d.mts';

export type SlipSheet = {
  approval: {
    id: string;
    revision: number;
    shift_name: string;
    shift_date: string;
    plant_name: string;
    plant_code: string;
  };
  slips: Slip[];
  held: { lotId: string; reason: string }[];
  problems: string[];
};

function LotCode({ lotId }: { lotId: string }) {
  const box = qrViewBox();
  return (
    <svg viewBox={`0 0 ${box} ${box}`} role="img" aria-label={`Lot ${lotId} code`}>
      <rect width="100%" height="100%" fill="#fff" />
      <path fill="#000" d={qrPath(qrMatrix(lotId))} />
    </svg>
  );
}

function LotSlip({ slip, plant, footer }: { slip: Slip; plant: string; footer: string }) {
  return (
    <article className="slip">
      <div className="slip-head">
        <b>{plant}</b>
        <b>LOT SLIP</b>
      </div>
      <h3>{slip.lotId}</h3>
      <LotCode lotId={slip.lotId} />
      <h4>{slip.description}</h4>
      <p>{slip.sku}</p>
      <p>
        {slip.family ? `${slip.family} · ` : ''}
        <b>{slip.quantity} planned</b>
      </p>
      <p>
        {slip.orderNo}
        {slip.orderType ? ` · ${slip.orderType}` : ''} · Due {slip.due}
      </p>
      {/* A split lot is the one case where the paper has to argue with the operator's instinct:
          finishing this half is not finishing the lot. */}
      {slip.segment ? (
        <p className="slip-segment">
          Remaining work for {slip.parentLot}. Rejoin the whole batch before handing it on.
        </p>
      ) : null}
      <p className="slip-route">{slip.route}</p>
      <footer>{footer}</footer>
    </article>
  );
}

export function SlipPreview({ sheet, onClose }: { sheet: SlipSheet; onClose: () => void }) {
  // The print time is read once, when the preview opens, so that every slip on every sheet of
  // one printing carries the same stamp -- which is what makes two slips comparable on the floor.
  const printedAt = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const footer = slipFooter(sheet.approval, printedAt);
  const sheets = slipSheets(sheet.slips, SLIPS_PER_SHEET);

  return createPortal(
    <div className="slip-preview" role="dialog" aria-label="Lot slips">
      <div className="slip-controls">
        <button type="button" className="primary" onClick={() => window.print()}>
          Print A4 · four A6 slips
        </button>
        <button type="button" onClick={onClose}>
          Close preview
        </button>
      </div>
      {sheet.held.length ? (
        <p className="slip-held">
          No slip for {sheet.held.map((h) => h.lotId).join(', ')} — held for materials. A held lot
          is not offered to any machine, so printing paper for it would contradict the floor.
        </p>
      ) : null}
      {sheets.map((slips, index) => (
        <section className="slip-sheet" key={index}>
          {slips.map((slip) => (
            <LotSlip
              key={slip.lotId}
              slip={slip}
              plant={sheet.approval.plant_name}
              footer={footer}
            />
          ))}
        </section>
      ))}
    </div>,
    document.body,
  );
}
