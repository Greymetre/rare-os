// AV-13.1: approving a shift, and reading what was approved.
//
// The floor works to a frozen copy, not to the planner's live calculation. A planner re-runs the
// scheduler all day; an operator who started a lot at 07:10 must still find that lot at 07:40.
// So Approve copies the published plan into a revision, and a revision is never edited — approving
// again writes the next one and leaves the old one standing.
//
// The material gate reaches the operator here. A lot whose order is gated or cannot be validated
// is kept in the revision with the reason, so the planner can see what is being held back, and is
// never offered to a machine.
import { useEffect, useState } from 'react';
import { useApi } from './api-client';
import { SlipPreview, type SlipSheet } from './slips';

type Paper = {
  previous: number | null;
  outstanding: number;
  items: {
    lotId: string;
    kind: 'new' | 'quantity' | 'route' | 'withdrawn';
    sentence: string;
    done: boolean;
  }[];
};

type Shift = { sequence: number; name: string; start_time: string; end_time: string };
type Summary = {
  jobs: number;
  lots: number;
  released: number;
  held: number;
  heldLots: string[];
  lanes: number;
};
type Approval = {
  id: string;
  revision: number;
  shift_date: string;
  shift_sequence: number;
  shift_name: string;
  starts_at: string;
  ends_at: string;
  run_no: number;
  approved_at: string;
  approved_by_name: string | null;
  jobs: number;
};
type Job = {
  parent_lot: string;
  lot_id: string;
  sequence: number;
  operation_code: string;
  machine: number;
  quantity: string;
  planned_start: string;
  planned_finish: string;
  material_released: boolean;
  gate_reason: string;
  resource_code: string;
  resource_name: string;
  section_name: string | null;
};

// AV-13.8 what the merge with the shift before did, said before Approve is pressed.
type Carried = {
  planned: number;
  kept: number;
  dropped: number;
  reduced: number;
  missing: number;
  missingQuantity: number;
  shift: { date: string; name: string } | null;
  sentences: string[];
};

const clock = (value: string) =>
  value ? new Date(value).toISOString().slice(0, 16).replace('T', ' ') : '';

export function ShiftSchedule({
  csrf,
  plantId,
  permissions,
  refreshKey,
}: {
  csrf: string;
  plantId: string;
  permissions: string[];
  refreshKey: number;
}) {
  const call = useApi(csrf);
  const may = permissions.includes('shopfloor.confirm');
  // Paper is acted on, so it is drawn by the planner who approved the shift or the supervisor on
  // the floor. A plant head reads this screen and does not print from it.
  const mayPrint = may || permissions.includes('shopfloor.supervise');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [shift, setShift] = useState<number | null>(null);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [run, setRun] = useState<any>(null);
  const [preview, setPreview] = useState<Summary | null>(null);
  const [carried, setCarried] = useState<Carried | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [items, setItems] = useState<Approval[]>([]);
  const [open, setOpen] = useState<{ approval: Approval; jobs: Job[] } | null>(null);
  const [sheet, setSheet] = useState<SlipSheet | null>(null);
  const [paper, setPaper] = useState<Paper | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setBusy(true);
    setError('');
    const query = `date=${date}${shift === null ? '' : `&shift=${shift}`}`;
    Promise.all([
      call(`plants/${plantId}/shift-board?${query}`),
      call(`plants/${plantId}/shift-approvals`),
      call(`plants/${plantId}/slip-reprints`).catch(() => null),
    ])
      .then(([board, list, reissue]) => {
        if (!live) return;
        setPaper(reissue);
        setChosen((reissue?.items ?? []).filter((i: any) => !i.done).map((i: any) => i.lotId));
        setShifts(board.shifts ?? []);
        setRun(board.run ?? null);
        setPreview(board.preview ?? null);
        setCarried(board.carried ?? null);
        setProblems(board.problems ?? []);
        setItems(list.items ?? []);
        if (shift === null && board.shifts?.length) setShift(Number(board.shifts[0].sequence));
      })
      .catch((e) => live && setError(e.message))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [plantId, refreshKey, tick, date, shift]);

  const approve = async () => {
    setError('');
    setNote('');
    try {
      const d = await call(`plants/${plantId}/shift-approvals`, 'POST', { date, shift });
      setNote(d.message ?? 'Approved.');
      setTick((n) => n + 1);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const openRevision = async (row: Approval) => {
    setError('');
    try {
      const d = await call(`plants/${plantId}/shift-approvals/${row.id}`);
      setOpen({ approval: d.approval, jobs: d.jobs ?? [] });
    } catch (e: any) {
      setError(e.message);
    }
  };

  // AV-13.4 (step 3): recording the reissue and drawing the corrected paper are one act.
  const reissue = async () => {
    setError('');
    setNote('');
    setBusy(true);
    try {
      const d = await call(`plants/${plantId}/slip-reprints`, 'POST', { lots: chosen });
      setNote(d.message ?? 'Recorded.');
      if (d.sheet?.slips?.length) setSheet(d.sheet);
      setTick((n) => n + 1);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const openSlips = async (row: Approval) => {
    setError('');
    try {
      setSheet(await call(`plants/${plantId}/shift-approvals/${row.id}/slips`));
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>Shift schedule</h2>
        <span className="badge">{items.length}</span>
      </div>
      <p className="hint">
        Approving freezes a copy of the published schedule. The floor works to that copy, so a later
        calculation cannot move a lot an operator has already started. Approving again does not edit
        this revision; it writes the next one.
      </p>

      <div className="filters">
        <label>
          Shift date
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          Shift
          <select
            value={shift ?? ''}
            onChange={(e) => setShift(e.target.value ? Number(e.target.value) : null)}
          >
            {!shifts.length ? <option value="">No shift on this calendar</option> : null}
            {shifts.map((s) => (
              <option key={s.sequence} value={s.sequence}>
                {s.name} ({s.start_time}–{s.end_time})
              </option>
            ))}
          </select>
        </label>
      </div>

      {run ? (
        <p className="hint">
          Published calculation #{run.run_no}
          {run.published_by_name ? `, by ${run.published_by_name}` : ''} on{' '}
          {clock(run.published_at)}.
        </p>
      ) : null}

      {preview ? (
        <div className="tiles">
          <div className="tile">
            <strong>{preview.jobs}</strong>
            <span>Operations to freeze</span>
          </div>
          <div className="tile">
            <strong>{preview.lots}</strong>
            <span>Lots</span>
          </div>
          <div className="tile">
            <strong>{preview.released}</strong>
            <span>Released to a machine</span>
          </div>
          <div className="tile">
            <strong>{preview.held}</strong>
            <span>Held for materials</span>
          </div>
        </div>
      ) : null}

      {preview?.heldLots.length ? (
        <p className="hint">
          Held for materials: {preview.heldLots.join(', ')}. These stay in the revision with their
          reason and are not offered to any machine.
        </p>
      ) : null}

      {carried && (carried.dropped || carried.reduced || carried.missing) ? (
        <div className="floor-card">
          <h3>Read against the shift before</h3>
          <p className="hint">
            {carried.shift
              ? `The last shift approved here was ${carried.shift.name} on ${carried.shift.date}. `
              : ''}
            What it made has been taken off this plan, so nothing is asked for twice. These{' '}
            {carried.dropped + carried.reduced} operation
            {carried.dropped + carried.reduced === 1 ? '' : 's'} differ from the published
            calculation:
          </p>
          <ul>
            {carried.sentences.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {carried.missing ? (
            <p className="field-error">
              {carried.missingQuantity} still has to be made on work this plan does not contain.
              Check those orders before approving — approving will not carry them.
            </p>
          ) : null}
        </div>
      ) : null}

      {problems.map((p) => (
        <p className="field-error" key={p}>
          {p}
        </p>
      ))}
      {note ? <p className="hint">{note}</p> : null}
      {error ? <p className="field-error">{error}</p> : null}

      {may ? (
        <p>
          <button type="button" disabled={busy || !!problems.length} onClick={() => void approve()}>
            Approve this shift
          </button>
        </p>
      ) : null}

      <div className="panel-heading">
        <h2>Approved revisions</h2>
      </div>
      {paper?.items?.length ? (
        <div className="floor-card">
          <div className="panel-heading">
            <h3>Paper the last re-plan made wrong</h3>
            <span className="badge">{paper.outstanding} TO DO</span>
          </div>
          <p className="hint">
            Revision {paper.previous} is still in somebody's hand. A slip carries a lot, a quantity
            and a route — never a machine — so only these three things change paper: a segment that
            has never been printed, a lot whose quantity the re-plan changed, and a lot this
            revision no longer has, whose slip has to be collected.
          </p>
          <table>
            <caption className="sr-only">Slips to reissue at this revision</caption>
            <thead>
              <tr>
                <th scope="col"></th>
                <th scope="col">Lot</th>
                <th scope="col">What to do with the paper</th>
                <th scope="col">Reissued</th>
              </tr>
            </thead>
            <tbody>
              {paper.items.map((item) => (
                <tr key={item.lotId}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Reissue ${item.lotId}`}
                      checked={chosen.includes(item.lotId)}
                      disabled={!mayPrint}
                      onChange={(e) =>
                        setChosen((was) =>
                          e.target.checked
                            ? [...new Set([...was, item.lotId])]
                            : was.filter((l) => l !== item.lotId),
                        )
                      }
                    />
                  </td>
                  <td>{item.lotId}</td>
                  <td>{item.sentence}</td>
                  <td>{item.done ? 'Yes' : 'Not yet'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {mayPrint ? (
            <p>
              <button
                type="button"
                disabled={busy || !chosen.length}
                onClick={() => void reissue()}
              >
                Reissue {chosen.length} slip(s)
              </button>
            </p>
          ) : null}
        </div>
      ) : null}

      <table>
        <caption className="sr-only">Approved shift revisions, newest first</caption>
        <thead>
          <tr>
            <th scope="col">Revision</th>
            <th scope="col">Shift</th>
            <th scope="col">From</th>
            <th scope="col">To</th>
            <th scope="col">Operations</th>
            <th scope="col">Calculation</th>
            <th scope="col">Approved</th>
            <th scope="col"></th>
          </tr>
        </thead>
        <tbody>
          {items.map((row) => (
            <tr key={row.id}>
              <td>{row.revision}</td>
              <td>
                {row.shift_name} · {row.shift_date}
              </td>
              <td>{clock(row.starts_at)}</td>
              <td>{clock(row.ends_at)}</td>
              <td>{row.jobs}</td>
              <td>#{row.run_no}</td>
              <td>
                {clock(row.approved_at)}
                {row.approved_by_name ? ` · ${row.approved_by_name}` : ''}
              </td>
              <td>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => void openRevision(row)}
                >
                  Open
                </button>
                {mayPrint ? (
                  <button type="button" className="text-button" onClick={() => void openSlips(row)}>
                    Print slips
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
          {!items.length && !busy ? (
            <tr>
              <td colSpan={8} className="hint">
                No shift has been approved for this plant yet.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>

      {open ? (
        <>
          <div className="panel-heading">
            <h2>Revision {open.approval.revision}</h2>
            <button type="button" className="text-button" onClick={() => setOpen(null)}>
              Close
            </button>
          </div>
          <table>
            <caption className="sr-only">The operations frozen in this revision</caption>
            <thead>
              <tr>
                <th scope="col">Lot</th>
                <th scope="col">Step</th>
                <th scope="col">Operation</th>
                <th scope="col">Machine</th>
                <th scope="col">Section</th>
                <th scope="col">Quantity</th>
                <th scope="col">Planned start</th>
                <th scope="col">Materials</th>
              </tr>
            </thead>
            <tbody>
              {open.jobs.map((j) => (
                <tr key={`${j.lot_id}/${j.sequence}`}>
                  <td>{j.lot_id}</td>
                  <td>{j.sequence}</td>
                  <td>{j.operation_code}</td>
                  <td>
                    {j.resource_code} M{j.machine}
                  </td>
                  <td>{j.section_name ?? 'No section'}</td>
                  <td>{Number(j.quantity)}</td>
                  <td>{clock(j.planned_start)}</td>
                  <td>{j.material_released ? 'Released' : j.gate_reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}

      {sheet ? <SlipPreview sheet={sheet} onClose={() => setSheet(null)} /> : null}
    </section>
  );
}
