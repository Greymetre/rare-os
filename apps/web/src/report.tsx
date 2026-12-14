// AV-13.3: what one machine reports, and what a supervisor is left to answer for.
//
// Two screens live here. "My machine" is the operator's: one lane, the lots frozen for it, and
// two actions -- start what the slip says, finish it with what came off. "Remakes & exceptions"
// is the supervisor's: the rejections waiting to be remade and the lots started out of turn.
//
// Nothing on either screen is a stored number. The quantities come from the report rows every
// time they are drawn, so no tally can drift from what was reported. And no decision is taken
// here: a rejection raises a remake request, it does not release anything, and an out-of-sequence
// start is recorded with its reason rather than refused.
import { useEffect, useState } from 'react';
import { useApi } from './api-client';

type Machine = {
  id: string;
  code: string;
  name: string;
  machine_count: number;
  section_name: string | null;
};
type Reason = { id: string; code: string; name: string; kind: string };
type Row = {
  lotId: string;
  parentLot: string;
  sequence: number;
  operationCode: string;
  plannedQuantity: number;
  inputQuantity: number;
  open: number;
  good: number;
  reject: number;
  plannedStart: string;
  status: 'waiting' | 'running' | 'paused' | 'done';
  upstreamReady: boolean;
};
type Running = { id: string; lot_id: string; sequence: number; started_at: string };
type Board = {
  approval: { id: string; revision: number; shift_name: string; shift_date: string } | null;
  lane: Machine | null;
  jobs: Row[];
  next: Row | null;
  running: Running | null;
  problems: string[];
};

// The tablet's own clock, not UTC. An operator reads "since 09:40" against the wall behind them,
// so the planner's UTC convention on the schedule screens would be off by the plant's offset
// here -- five and a half hours at Barjora.
const clock = (value: string) =>
  value ? new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
const STATUS: Record<Row['status'], string> = {
  waiting: 'Waiting',
  running: 'Running',
  paused: 'Part done',
  done: 'Finished',
};

export function MyMachine({
  csrf,
  plantId,
  refreshKey,
}: {
  csrf: string;
  plantId: string;
  refreshKey: number;
}) {
  const call = useApi(csrf);
  const [machines, setMachines] = useState<Machine[]>([]);
  const [resource, setResource] = useState('');
  const [machine, setMachine] = useState(1);
  const [board, setBoard] = useState<Board | null>(null);
  const [sequenceReasons, setSequenceReasons] = useState<Reason[]>([]);
  const [rejectReasons, setRejectReasons] = useState<Reason[]>([]);
  const [lot, setLot] = useState('');
  // The scan answer. `needsReason` is the gate: the lot is real and on this lane, but it is not
  // the one the scheduler put next, so it may be started only with a reason recorded.
  const [scan, setScan] = useState<{ ok: boolean; message: string; needsReason?: boolean } | null>(
    null,
  );
  const [sequenceReason, setSequenceReason] = useState('');
  const [good, setGood] = useState('');
  const [reject, setReject] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setError('');
    Promise.all([
      call(`plants/${plantId}/machines`),
      call(`plants/${plantId}/shopfloor-reasons?kind=sequence`),
      call(`plants/${plantId}/shopfloor-reasons?kind=reject`),
    ])
      .then(([list, seq, rej]) => {
        if (!live) return;
        setMachines(list.items ?? []);
        setSequenceReasons(seq.items ?? []);
        setRejectReasons(rej.items ?? []);
        if (list.items?.length) setResource((r) => r || String(list.items[0].id));
      })
      .catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [plantId, refreshKey]);

  useEffect(() => {
    if (!resource) return;
    let live = true;
    setBusy(true);
    setError('');
    call(`plants/${plantId}/machine-board?resource=${resource}&machine=${machine}`)
      .then((d) => live && setBoard(d))
      .catch((e) => live && setError(e.message))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [plantId, resource, machine, refreshKey, tick]);

  const lane = machines.find((m) => m.id === resource) ?? null;
  const running = board?.running ?? null;
  const runningRow = running
    ? (board?.jobs.find(
        (j) => j.lotId === running.lot_id && j.sequence === Number(running.sequence),
      ) ?? null)
    : null;

  const check = async () => {
    setError('');
    setNote('');
    setScan(null);
    setSequenceReason('');
    try {
      setScan(
        await call(`plants/${plantId}/machine-board/scan`, 'POST', {
          resource,
          machine,
          lot,
        }),
      );
    } catch (e: any) {
      setError(e.message);
    }
  };

  const start = async () => {
    setError('');
    setNote('');
    try {
      const d = await call(`plants/${plantId}/machine-board/start`, 'POST', {
        resource,
        machine,
        lot,
        reason: sequenceReason,
      });
      setNote(d.message ?? 'Started.');
      setScan(null);
      setLot('');
      setSequenceReason('');
      setTick((n) => n + 1);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const finish = async () => {
    setError('');
    setNote('');
    try {
      const d = await call(`plants/${plantId}/machine-board/end`, 'POST', {
        resource,
        machine,
        good: good || '0',
        reject: reject || '0',
        reason: rejectReason,
      });
      setNote(d.message ?? 'Reported.');
      setGood('');
      setReject('');
      setRejectReason('');
      setTick((n) => n + 1);
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>My machine</h2>
        {board?.approval ? <span className="badge">REVISION {board.approval.revision}</span> : null}
      </div>
      <p className="hint">
        This is the shift the planner approved, not the live plan. Scan the lot on your slip, start
        it, and report what came off. A rejection raises a remake request for the supervisor; it
        does not release anything by itself.
      </p>

      <div className="filters">
        <label>
          Machine
          <select
            value={resource}
            onChange={(e) => {
              setResource(e.target.value);
              setMachine(1);
              setScan(null);
            }}
          >
            {!machines.length ? <option value="">No machine in this plant</option> : null}
            {machines.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
                {m.section_name ? ` · ${m.section_name}` : ''}
              </option>
            ))}
          </select>
        </label>
        <label>
          Machine number
          <select
            value={machine}
            onChange={(e) => {
              setMachine(Number(e.target.value));
              setScan(null);
            }}
          >
            {Array.from({ length: lane?.machine_count ?? 1 }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error ? (
        <div className="error" role="alert">
          {error}
        </div>
      ) : null}
      {note ? <p role="status">{note}</p> : null}
      {board?.problems.map((p) => (
        <p key={p} className="hint">
          {p}
        </p>
      ))}

      {running && runningRow ? (
        <div className="floor-card">
          <div className="panel-heading">
            <h3>
              Running: {running.lot_id} · {runningRow.operationCode}
            </h3>
            <span className="badge">SINCE {clock(running.started_at)}</span>
          </div>
          <p className="hint">
            {runningRow.open} of {runningRow.inputQuantity} still open on this operation.
            {runningRow.good || runningRow.reject
              ? ` Already reported: ${runningRow.good} good, ${runningRow.reject} reject.`
              : ''}
          </p>
          <div className="filters">
            <label>
              Good quantity
              <input
                type="text"
                inputMode="decimal"
                value={good}
                onChange={(e) => setGood(e.target.value)}
              />
            </label>
            <label>
              Reject quantity
              <input
                type="text"
                inputMode="decimal"
                value={reject}
                onChange={(e) => setReject(e.target.value)}
              />
            </label>
            {Number(reject) > 0 ? (
              <label>
                Reject reason
                <select value={rejectReason} onChange={(e) => setRejectReason(e.target.value)}>
                  <option value="">Choose a reason</option>
                  {rejectReasons.map((r) => (
                    <option key={r.id} value={r.code}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
          <p>
            <button type="button" disabled={busy} onClick={() => void finish()}>
              Report and finish this run
            </button>
          </p>
          <p className="hint">
            Reporting part of the batch leaves the operation open: the rest can be reported on the
            next run.
          </p>
        </div>
      ) : (
        <div className="floor-card">
          <div className="panel-heading">
            <h3>Start a lot</h3>
          </div>
          {board?.next ? (
            <p className="hint">
              Next in the plan: <strong>{board.next.lotId}</strong> · {board.next.operationCode} ·{' '}
              {board.next.open} to make.
            </p>
          ) : null}
          <div className="filters">
            <label>
              Lot code
              <input
                type="text"
                value={lot}
                autoComplete="off"
                onChange={(e) => {
                  setLot(e.target.value);
                  setScan(null);
                }}
              />
            </label>
          </div>
          <p>
            <button type="button" disabled={busy || !lot.trim()} onClick={() => void check()}>
              Check this lot
            </button>
          </p>
          {scan ? (
            <p className={scan.ok ? 'hint' : 'error'} role={scan.ok ? 'status' : 'alert'}>
              {scan.message}
            </p>
          ) : null}
          {scan?.needsReason ? (
            <div className="filters">
              <label>
                Why out of sequence
                <select value={sequenceReason} onChange={(e) => setSequenceReason(e.target.value)}>
                  <option value="">Choose a reason</option>
                  {sequenceReasons.map((r) => (
                    <option key={r.id} value={r.code}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}
          {scan?.ok || scan?.needsReason ? (
            <p>
              <button
                type="button"
                disabled={busy || (scan?.needsReason === true && !sequenceReason)}
                onClick={() => void start()}
              >
                Start this lot
              </button>
            </p>
          ) : null}
        </div>
      )}

      <div className="panel-heading">
        <h3>This shift on this machine</h3>
        <span className="badge">{board?.jobs.length ?? 0}</span>
      </div>
      <table>
        <caption className="sr-only">Lots frozen for this machine in the approved shift</caption>
        <thead>
          <tr>
            <th scope="col">Lot</th>
            <th scope="col">Step</th>
            <th scope="col">Operation</th>
            <th scope="col">Planned</th>
            <th scope="col">To make</th>
            <th scope="col">Good</th>
            <th scope="col">Reject</th>
            <th scope="col">Open</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {(board?.jobs ?? []).map((row) => (
            <tr key={`${row.lotId}-${row.sequence}`}>
              <td>{row.lotId}</td>
              <td>{row.sequence}</td>
              <td>{row.operationCode}</td>
              <td>{row.plannedQuantity}</td>
              <td>{row.inputQuantity}</td>
              <td>{row.good}</td>
              <td>{row.reject}</td>
              <td>{row.open}</td>
              <td>
                {STATUS[row.status]}
                {row.status === 'waiting' && !row.upstreamReady ? ' · upstream' : ''}
              </td>
            </tr>
          ))}
          {!(board?.jobs ?? []).length && !busy ? (
            <tr>
              <td colSpan={9} className="hint">
                Nothing is released to this machine in the approved shift.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </section>
  );
}

export function RemakesAndExceptions({
  csrf,
  plantId,
  refreshKey,
}: {
  csrf: string;
  plantId: string;
  refreshKey: number;
}) {
  const call = useApi(csrf);
  const [log, setLog] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setBusy(true);
    setError('');
    call(`plants/${plantId}/report-log`)
      .then((d) => live && setLog(d))
      .catch((e) => live && setError(e.message))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [plantId, refreshKey]);

  const remakes = log?.remakes ?? [];
  const exceptions = log?.exceptions ?? [];
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>Remakes &amp; exceptions</h2>
        {log?.approval ? <span className="badge">REVISION {log.approval.revision}</span> : null}
      </div>
      <p className="hint">
        Both lists are read from what the floor reported; neither is a record of its own. A remake
        request is raised by a rejection and waits for your decision — nothing has been released and
        no order has been changed.
      </p>
      {error ? (
        <div className="error" role="alert">
          {error}
        </div>
      ) : null}

      <div className="panel-heading">
        <h3>Remake requests</h3>
        <span className="badge">{remakes.length}</span>
      </div>
      <table>
        <caption className="sr-only">Rejections reported this shift, waiting to be remade</caption>
        <thead>
          <tr>
            <th scope="col">Lot</th>
            <th scope="col">Step</th>
            <th scope="col">Operation</th>
            <th scope="col">Quantity</th>
            <th scope="col">Reason</th>
            <th scope="col">Reported</th>
          </tr>
        </thead>
        <tbody>
          {remakes.map((row: any) => (
            <tr key={row.reportId}>
              <td>{row.lotId}</td>
              <td>{row.sequence}</td>
              <td>{row.operationCode}</td>
              <td>{row.quantity}</td>
              <td>{row.reason}</td>
              <td>
                {clock(row.reportedAt)}
                {row.reportedBy ? ` · ${row.reportedBy}` : ''}
              </td>
            </tr>
          ))}
          {!remakes.length && !busy ? (
            <tr>
              <td colSpan={6} className="hint">
                Nothing has been rejected in this shift.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>

      <div className="panel-heading">
        <h3>Started out of sequence</h3>
        <span className="badge">{exceptions.length}</span>
      </div>
      <table>
        <caption className="sr-only">Lots started out of the scheduler&apos;s order</caption>
        <thead>
          <tr>
            <th scope="col">Lot</th>
            <th scope="col">Step</th>
            <th scope="col">Reason</th>
            <th scope="col">Started</th>
          </tr>
        </thead>
        <tbody>
          {exceptions.map((row: any) => (
            <tr key={row.sessionId}>
              <td>{row.lotId}</td>
              <td>{row.sequence}</td>
              <td>{row.reason}</td>
              <td>
                {clock(row.startedAt)}
                {row.startedBy ? ` · ${row.startedBy}` : ''}
              </td>
            </tr>
          ))}
          {!exceptions.length && !busy ? (
            <tr>
              <td colSpan={4} className="hint">
                Every lot was started in the planned order.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </section>
  );
}
