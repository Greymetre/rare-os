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
import { useCallback, useEffect, useRef, useState } from 'react';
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
  startedAt: string | null;
  endedAt: string | null;
  minutes: number | null;
  runs: number;
  running: boolean;
};
type Running = { id: string; lot_id: string; sequence: number; started_at: string };
type Stop = {
  id: string;
  event_no: number;
  reason: string;
  started_at: string;
  expected_return_at: string;
  confirmed_at: string | null;
  machine: number | null;
};
type Board = {
  approval: { id: string; revision: number; shift_name: string; shift_date: string } | null;
  lane: Machine | null;
  jobs: Row[];
  next: Row | null;
  running: Running | null;
  stop: Stop | null;
  problems: string[];
};

// The tablet's own clock, not UTC. An operator reads "since 09:40" against the wall behind them,
// so the planner's UTC convention on the schedule screens would be off by the plant's offset
// here -- five and a half hours at Barjora.
const clock = (value: string) =>
  value ? new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
// How long a machine has been standing still, said the way a supervisor would say it. The engine
// keeps the exact minutes (two decimals) because the planner needs them; "0.01 min" on a screen
// is just noise, and a stop that started seconds ago is "just now".
const sinceStopped = (minutes: number) => {
  const m = Math.round(Number(minutes) || 0);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
};
// How long an operation took. The engine counts only closed runs, so an operation somebody is
// still working on has no total yet and says so rather than printing a zero that would read as
// "it took no time". Under a minute is spelled out for the same reason: "0 min" is a wrong
// answer, "under a minute" is the right one.
const took = (row: Row) => {
  if (row.running) return 'running';
  if (row.minutes === null || !row.runs) return '—';
  const m = Math.round(row.minutes);
  if (m < 1) return 'under a minute';
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
};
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
  const [downReasons, setDownReasons] = useState<Reason[]>([]);
  const [downReason, setDownReason] = useState('');
  const [downMinutes, setDownMinutes] = useState('30');
  const [lot, setLot] = useState('');
  // The scan answer. `needsReason` is the gate: the lot is real and on this lane, but it is not
  // the one the scheduler put next, so it may be started only with a reason recorded.
  const [scan, setScan] = useState<{ ok: boolean; message: string; needsReason?: boolean } | null>(
    null,
  );
  const [sequenceReason, setSequenceReason] = useState('');
  // AV-13.6: the three ways a lot gets confirmed on a tablet. The camera is the one the floor
  // wants; the other two exist because it is the one most likely to be unavailable -- an older
  // browser, a denied permission, a tablet with no rear camera, a lens nobody can clean.
  const [camera, setCamera] = useState(false);
  const [cameraNote, setCameraNote] = useState('');
  const [simulated, setSimulated] = useState('');
  const video = useRef<HTMLVideoElement | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const cameraTimer = useRef<number | null>(null);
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
      call(`plants/${plantId}/shopfloor-reasons?kind=down`),
    ])
      .then(([list, seq, rej, down]) => {
        if (!live) return;
        setMachines(list.items ?? []);
        setSequenceReasons(seq.items ?? []);
        setRejectReasons(rej.items ?? []);
        setDownReasons(down.items ?? []);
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
  const stopped = board?.stop ?? null;
  const running = board?.running ?? null;
  const runningRow = running
    ? (board?.jobs.find(
        (j) => j.lotId === running.lot_id && j.sequence === Number(running.sequence),
      ) ?? null)
    : null;

  // The code is passed in rather than read from state: a scan has to be checked against the id the
  // camera just read, and state has not re-rendered yet when it is.
  const check = async (code = lot) => {
    const id = code.trim();
    setError('');
    setNote('');
    setScan(null);
    setSequenceReason('');
    setLot(id);
    if (!id) return;
    try {
      setScan(
        await call(`plants/${plantId}/machine-board/scan`, 'POST', {
          resource,
          machine,
          lot: id,
        }),
      );
    } catch (e: any) {
      setError(e.message);
    }
  };

  // Stopping is not optional housekeeping: a camera left running holds the lens on, drains the
  // tablet and keeps a recording indicator lit on a shop floor.
  const stopCamera = useCallback(() => {
    if (cameraTimer.current !== null) {
      clearTimeout(cameraTimer.current);
      cameraTimer.current = null;
    }
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
    setCamera(false);
  }, []);

  // Leaving this screen, changing lane, or unmounting must all put the lens down.
  useEffect(() => stopCamera, [stopCamera]);
  useEffect(() => {
    stopCamera();
  }, [resource, machine, stopCamera]);

  const openCamera = async () => {
    setCameraNote('');
    setError('');
    const detector = (window as any).BarcodeDetector;
    if (!detector || !navigator.mediaDevices?.getUserMedia) {
      setCameraNote(
        'This browser cannot read a QR code from the camera. Pick the lot below, or type the id from the slip.',
      );
      return;
    }
    try {
      stopCamera();
      stream.current = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      setCamera(true);
    } catch {
      // A denied permission and a tablet with no camera arrive the same way, and the operator can
      // do nothing about either: say what still works instead of what failed.
      setCameraNote(
        'The camera could not be opened. Pick the lot below, or type the id from the slip.',
      );
      stopCamera();
    }
  };

  // The reader runs only while the video element is on the page, which is why it waits for
  // `camera` rather than starting inside openCamera: the element does not exist until then.
  useEffect(() => {
    if (!camera || !video.current || !stream.current) return;
    const element = video.current;
    element.srcObject = stream.current;
    let live = true;
    const detector = new (window as any).BarcodeDetector({ formats: ['qr_code'] });
    const read = async () => {
      if (!live || !stream.current) return;
      try {
        const codes = await detector.detect(element);
        if (codes.length) {
          stopCamera();
          // The slip carries the lot id and nothing else (AV-13.2), so this is the id.
          void check(String(codes[0].rawValue));
          return;
        }
      } catch {
        stopCamera();
        setCameraNote(
          'The camera stopped reading. Pick the lot below, or type the id from the slip.',
        );
        return;
      }
      cameraTimer.current = window.setTimeout(read, 300);
    };
    void element.play().then(read, () => {
      stopCamera();
      setCameraNote(
        'The camera could not be shown. Pick the lot below, or type the id from the slip.',
      );
    });
    return () => {
      live = false;
    };
  }, [camera]);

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

  const reportStop = async () => {
    setError('');
    setNote('');
    try {
      const d = await call(`plants/${plantId}/machine-board/stop`, 'POST', {
        resource,
        machine,
        reason: downReason,
        minutes: Number(downMinutes),
      });
      setNote(d.message ?? 'Reported.');
      setDownReason('');
      setTick((n) => n + 1);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const recordReturn = async () => {
    setError('');
    setNote('');
    try {
      const d = await call(`plants/${plantId}/machine-board/return`, 'POST', { resource, machine });
      setNote(d.message ?? 'The machine is back.');
      setTick((n) => n + 1);
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    // AV-13.6: `floor-touch` is the tablet. It is a class on this screen rather than a change to
    // the buttons themselves, because the planner's screens are read sitting down with a mouse and
    // their dense tables would grow by a third if every control in the product got bigger.
    <section className="panel floor-touch">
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

      {stopped ? (
        <div className="floor-card">
          <div className="panel-heading">
            <h3>This machine is down · DT-{stopped.event_no}</h3>
            <span className="badge">SINCE {clock(stopped.started_at)}</span>
          </div>
          <p className="hint">
            {stopped.reason}. Expected back by {clock(stopped.expected_return_at)}
            {stopped.confirmed_at ? ', confirmed by your supervisor' : ', not yet confirmed'}. No
            lot can be started here until the return is recorded — the expected time passing does
            not open the machine.
          </p>
          <p>
            <button type="button" disabled={busy} onClick={() => void recordReturn()}>
              The machine is back
            </button>
          </p>
        </div>
      ) : running && runningRow ? (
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
          {/* AV-13.6: three ways in, in the order the floor should reach for them. The slip's code
              carries the lot id and nothing else, so all three end at the same check. */}
          <div className="scan-panel">
            <div className="scan-lens">
              {camera ? (
                <video ref={video} playsInline muted aria-label="Rear camera" />
              ) : (
                <div className="scan-lens-empty">
                  <span aria-hidden="true">▦</span>
                  <span>Rear camera · reads the lot id only</span>
                </div>
              )}
            </div>
            <div className="scan-actions">
              {camera ? (
                <button type="button" className="button" onClick={stopCamera}>
                  Stop the camera
                </button>
              ) : (
                <button type="button" className="button primary" onClick={() => void openCamera()}>
                  Open the rear camera
                </button>
              )}
            </div>
          </div>
          {cameraNote ? (
            <p className="hint" role="status">
              {cameraNote}
            </p>
          ) : null}
          <div className="filters">
            <label>
              Or pick the lot on this machine
              <select value={simulated} onChange={(e) => setSimulated(e.target.value)}>
                <option value="">Choose a lot</option>
                {(board?.jobs ?? [])
                  .filter((j) => j.status !== 'done')
                  .map((j) => (
                    <option key={`${j.lotId}-${j.sequence}`} value={j.lotId}>
                      {j.lotId} · {j.operationCode}
                    </option>
                  ))}
              </select>
            </label>
            <button
              type="button"
              className="button"
              disabled={busy || !simulated}
              onClick={() => void check(simulated)}
            >
              Check this lot
            </button>
          </div>
          <details className="scan-manual">
            <summary>Type the lot id instead</summary>
            <div className="filters">
              <label>
                Lot code
                <input
                  type="text"
                  value={lot}
                  autoComplete="off"
                  placeholder="The id printed on the slip"
                  onChange={(e) => {
                    setLot(e.target.value);
                    setScan(null);
                  }}
                />
              </label>
              <button
                type="button"
                className="button"
                disabled={busy || !lot.trim()}
                onClick={() => void check()}
              >
                Check this id
              </button>
            </div>
          </details>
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

      {!stopped ? (
        <div className="floor-card">
          <div className="panel-heading">
            <h3>The machine has stopped</h3>
          </div>
          <p className="hint">
            Report it as it happens. Every lot on this machine is blocked from the moment you
            report, and your supervisor is asked to confirm it.
          </p>
          <div className="filters">
            <label>
              What stopped it
              <select value={downReason} onChange={(e) => setDownReason(e.target.value)}>
                <option value="">Choose a reason</option>
                {downReasons.map((r) => (
                  <option key={r.id} value={r.code}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Expected back in (minutes)
              <input
                type="text"
                inputMode="numeric"
                value={downMinutes}
                onChange={(e) => setDownMinutes(e.target.value)}
              />
            </label>
          </div>
          <p>
            <button type="button" disabled={busy || !downReason} onClick={() => void reportStop()}>
              Report this machine down
            </button>
          </p>
        </div>
      ) : null}

      <div className="panel-heading">
        <h3>This shift on this machine</h3>
        <span className="badge">{board?.jobs.length ?? 0}</span>
      </div>
      <div className="table-wrap">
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
              {/* Last on purpose. Put before Status it widened the table past a tablet's panel
                  and clipped Status -- the one column an operator actually looks at. A column
                  added later is the column that may need a scroll, never an older one. */}
              <th scope="col">Time taken</th>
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
                <td className="took">
                  {took(row)}
                  {/* The two instants under the total, the way the rest of this table puts a
                    detail under its figure. An operator checking "did I start this at 18:27?"
                    reads them here; three columns of their own would have pushed Status off a
                    tablet's edge. Two runs on one operation is normal -- part of a batch
                    reported, the rest later -- and a total that silently covered both would be
                    read as one run. */}
                  {row.runs ? (
                    <div className="cell-sub">
                      {clock(row.startedAt ?? '')}
                      {row.endedAt ? ` → ${clock(row.endedAt)}` : ''}
                    </div>
                  ) : null}
                  {row.runs > 1 ? <div className="cell-sub">over {row.runs} runs</div> : null}
                </td>
              </tr>
            ))}
            {/* "in the approved shift" names a shift that may not exist. When none has been
              approved there is nothing to be released from, and saying otherwise sends the
              operator looking for work that was never planned. */}
            {!(board?.jobs ?? []).length && !busy && board ? (
              <tr>
                <td colSpan={10} className="hint">
                  {board.approval
                    ? 'Nothing is released to this machine in the approved shift.'
                    : 'No shift has been approved, so nothing is released to this machine.'}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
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

// AV-13.4 the supervisor's list of machines standing still. Confirming is not fixing anything:
// it is this supervisor saying the stop is real, which is what asks the planner to look at the
// schedule. A stop past its expected return is flagged so somebody goes and asks — it is never
// cleared by the clock.
export function MachineStops({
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
  const may = permissions.includes('shopfloor.supervise');
  const [items, setItems] = useState<any[]>([]);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setBusy(true);
    setError('');
    call(`plants/${plantId}/machine-stops`)
      .then((d) => live && setItems(d.items ?? []))
      .catch((e) => live && setError(e.message))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [plantId, refreshKey, tick]);

  const confirm = async (id: string) => {
    setError('');
    setNote('');
    try {
      const d = await call(`plants/${plantId}/machine-stops/${id}/confirm`, 'POST', {});
      setNote(d.message ?? 'Confirmed.');
      setTick((n) => n + 1);
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>Machine stops</h2>
        <span className="badge">{items.length}</span>
      </div>
      <p className="hint">
        Every machine standing still right now, longest first. A stop stays open until the floor
        records the machine back — an expected time that has passed is a question to ask, not a
        machine that is running.
      </p>
      {error ? (
        <div className="error" role="alert">
          {error}
        </div>
      ) : null}
      {note ? <p role="status">{note}</p> : null}
      <table>
        <caption className="sr-only">Machines reported down and not yet back</caption>
        <thead>
          <tr>
            <th scope="col">Stop</th>
            <th scope="col">Machine</th>
            <th scope="col">Reason</th>
            <th scope="col">Down for</th>
            <th scope="col">Expected back</th>
            <th scope="col">Reported by</th>
            <th scope="col">Confirmed</th>
            <th scope="col"></th>
          </tr>
        </thead>
        <tbody>
          {items.map((row) => (
            <tr key={row.id}>
              <td>DT-{row.eventNo}</td>
              <td>
                {row.resource}
                {row.machine === null ? ' · whole group' : ` · ${row.machine}`}
              </td>
              <td>{row.reason}</td>
              <td>
                {sinceStopped(row.downMinutes)}
                {row.overdue ? ' · past its expected return' : ''}
              </td>
              <td>{clock(row.expectedReturnAt)}</td>
              <td>{row.reportedBy}</td>
              <td>{row.confirmedAt ? `${clock(row.confirmedAt)} · ${row.confirmedBy}` : 'No'}</td>
              <td>
                {may && !row.confirmedAt ? (
                  <button
                    type="button"
                    className="text-button"
                    disabled={busy}
                    onClick={() => void confirm(row.id)}
                  >
                    Confirm
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
          {!items.length && !busy ? (
            <tr>
              <td colSpan={8} className="hint">
                Every machine on this floor is running.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </section>
  );
}
