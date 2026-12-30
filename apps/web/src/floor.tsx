// AV-13.5 the two readings of a shift.
//
// "Live floor" is read while the shift runs, by somebody who can walk over to a machine. It is
// ordered by what needs a person, not by machine number: stopped lanes first, then lanes that
// have said nothing for half an hour. A screen sorted by the plant's numbering buries the one
// lane that matters behind nine that are fine.
//
// "Shift report" is read at the end, by the planner who signs it off. Its figures are derived
// from the report rows every time it is drawn — nothing here is a stored total — and the
// signature records only that somebody read them and said yes. Anything reported afterwards
// makes the signature stale rather than quietly changing it.
import { useEffect, useState } from 'react';
import { useApi } from './api-client';

type Lane = {
  resourceId: string;
  resource: string;
  section: string;
  machine: number;
  state: 'down' | 'silent' | 'running' | 'idle' | 'done' | 'no_work';
  stop: { eventNo: number; reason: string } | null;
  downFor: number | null;
  lotId: string | null;
  runningFor: number | null;
  silentFor: number | null;
  jobs: number;
  open: number;
  good: number;
  reject: number;
};
type Lot = {
  parentLot: string;
  operations: number;
  completed: number;
  late: number;
  good: number;
  reject: number;
  planned: number;
  done: boolean;
  onPlan: boolean;
};

const STATE: Record<Lane['state'], string> = {
  down: 'Down',
  silent: 'Nothing reported',
  running: 'Running',
  idle: 'Idle',
  done: 'Finished',
  no_work: 'No work',
};

// "1 ENTRIES SINCE" is the kind of thing a planner reads once and stops trusting the screen for.
const entries = (n: number) => `${n} ${n === 1 ? 'entry' : 'entries'}`;

const minutes = (value: number | null) => {
  if (value === null) return '';
  if (value < 1) return 'just now';
  if (value < 60) return `${value} min`;
  return `${Math.floor(value / 60)} h ${String(value % 60).padStart(2, '0')} min`;
};
// How long an operation took, from its own closed runs. `minutes` above measures how long ago
// something happened and reads "just now" near zero; a duration near zero is not "just now", it
// is a run that was over in seconds -- so this one spells that out instead.
const took = (row: { minutes: number | null; runs: number; running: boolean }) => {
  if (row.running) return 'running';
  if (row.minutes === null || !row.runs) return '—';
  const m = Math.round(row.minutes);
  if (m < 1) return 'under a minute';
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
};
// "0 min ago" is a measurement nobody took, and "just now ago" is not English.
const ago = (value: number | null) =>
  value === null ? 'Never' : value < 1 ? 'just now' : `${minutes(value)} ago`;

function Tile({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="tile">
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

export function LiveFloor({
  csrf,
  plantId,
  refreshKey,
}: {
  csrf: string;
  plantId: string;
  refreshKey: number;
}) {
  const call = useApi(csrf);
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // The floor moves while this screen is open. Nothing refreshes on a timer -- a count that
  // changes under somebody's eyes while they are deciding where to walk is worse than one they
  // asked for -- so the screen says which moment it is showing, and the shell's Refresh asks
  // for the next one.
  const [read, setRead] = useState<Date | null>(null);

  useEffect(() => {
    let live = true;
    setBusy(true);
    setError('');
    call(`plants/${plantId}/live-floor`)
      .then((d) => {
        if (!live) return;
        setData(d);
        setRead(new Date());
      })
      .catch((e) => live && setError(e.message))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [plantId, refreshKey]);

  const lanes: Lane[] = data?.lanes ?? [];
  const lots: Lot[] = data?.lots ?? [];

  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>Live floor</h2>
        {data?.approval ? <span className="badge">REVISION {data.approval.revision}</span> : null}
        {read ? (
          <span className="hint">
            Read at {read.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
        ) : null}
      </div>
      <p className="hint">
        Every lane of this plant, the ones that need somebody first. A stopped machine is at the
        top; under it are the machines that have reported nothing for half an hour. Nothing on this
        screen can be changed from it — it says where to walk.
      </p>
      {error ? (
        <div className="error" role="alert">
          {error}
        </div>
      ) : null}
      {(data?.problems ?? []).map((p: string) => (
        <p key={p} className="hint">
          {p}
        </p>
      ))}
      {data?.counts ? (
        <div className="tiles">
          <Tile label="Machines down" value={data.counts.down} />
          <Tile label="Nothing reported in 30 min" value={data.counts.silent} />
          <Tile label="Running now" value={data.counts.running} />
          <Tile label="Lots on plan" value={data.lotCounts?.onPlan ?? 0} />
          <Tile label="Lots behind" value={data.lotCounts?.behind ?? 0} />
        </div>
      ) : null}

      <table>
        <caption className="sr-only">Lanes, the ones needing attention first</caption>
        <thead>
          <tr>
            <th scope="col">Machine</th>
            <th scope="col">Section</th>
            <th scope="col">State</th>
            <th scope="col">On it now</th>
            <th scope="col">Last reported</th>
            <th scope="col">Operations left</th>
            <th scope="col">Good</th>
            <th scope="col">Reject</th>
          </tr>
        </thead>
        <tbody>
          {lanes.map((lane) => (
            <tr key={`${lane.resourceId}|${lane.machine}`} className={lane.state}>
              <td>
                {lane.resource} · {lane.machine}
              </td>
              <td>{lane.section}</td>
              <td>
                {STATE[lane.state]}
                {lane.state === 'down' && lane.stop
                  ? ` · DT-${lane.stop.eventNo} ${lane.stop.reason} · ${minutes(lane.downFor)}`
                  : ''}
              </td>
              <td>{lane.lotId ? `${lane.lotId} · ${minutes(lane.runningFor)}` : ''}</td>
              <td>{ago(lane.silentFor)}</td>
              <td>
                {lane.open} of {lane.jobs}
              </td>
              <td>{lane.good}</td>
              <td>{lane.reject}</td>
            </tr>
          ))}
          {/* An empty table is not one fact. "No machines" is a statement about the plant, and
              it is false while the plant's lanes exist and the only thing missing is an approved
              shift -- which the paragraph above has already said. A screen that answers a
              refusal with a different, wrong reason sends somebody to fix the wrong thing. */}
          {!lanes.length && !busy && data ? (
            <tr>
              <td colSpan={8} className="hint">
                {data.approval
                  ? 'This plant has no machines yet.'
                  : 'No lane can be read until a shift is approved.'}
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>

      <div className="panel-heading">
        <h3>Lots</h3>
        <span className="badge">{lots.length}</span>
      </div>
      <table>
        <caption className="sr-only">Whole lots and how far they have got</caption>
        <thead>
          <tr>
            <th scope="col">Lot</th>
            <th scope="col">Operations done</th>
            <th scope="col">On plan</th>
            <th scope="col">Good</th>
            <th scope="col">Reject</th>
          </tr>
        </thead>
        <tbody>
          {lots.map((lot) => (
            <tr key={lot.parentLot}>
              <td>{lot.parentLot}</td>
              <td>
                {lot.completed} of {lot.operations}
              </td>
              <td>{lot.done ? 'Finished' : lot.onPlan ? 'Yes' : `${lot.late} behind`}</td>
              <td>{lot.good}</td>
              <td>{lot.reject}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function ShiftReport({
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
  const [data, setData] = useState<any>(null);
  const [note, setNote] = useState('');
  const [said, setSaid] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setBusy(true);
    setError('');
    call(`plants/${plantId}/shift-report`)
      .then((d) => live && setData(d))
      .catch((e) => live && setError(e.message))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [plantId, refreshKey, tick]);

  const confirm = async () => {
    setError('');
    setSaid('');
    setBusy(true);
    try {
      const d = await call(`plants/${plantId}/shift-report/confirm`, 'POST', { note });
      setSaid(d.message ?? 'Confirmed.');
      setNote('');
      setTick((n) => n + 1);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const totals = data?.totals;
  // A reading that could not be taken is not a reading saying "no". When the last fetch failed,
  // what is on screen is from before it -- and this panel is the one place where saying "nobody
  // has confirmed this shift" when the answer is simply unknown would get a shift confirmed
  // twice, or signed by somebody who thought they were the first.
  const unread = Boolean(error) && Boolean(data);
  const state = unread ? 'unknown' : (data?.confirmationState?.state ?? 'none');

  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>Shift report</h2>
        {data?.approval ? <span className="badge">REVISION {data.approval.revision}</span> : null}
      </div>
      <p className="hint">
        What was planned against what came off the machines. Every operation is in exactly one of
        three states, and the three add back to the plan — if they ever do not, this screen says so
        instead of printing figures nobody can check.
      </p>
      {error ? (
        <div className="error" role="alert">
          {error}
        </div>
      ) : null}
      {said ? <p role="status">{said}</p> : null}
      {(data?.problems ?? []).map((p: string) => (
        <p key={p} className="hint">
          {p}
        </p>
      ))}
      {data && data.reconciles === false ? (
        <div className="error" role="alert">
          These figures do not add up: {totals?.planned} planned against {totals?.completed} +{' '}
          {totals?.partlyDone} + {totals?.notStarted}. Nothing may be confirmed until they do.
        </div>
      ) : null}

      {totals ? (
        <div className="tiles">
          <Tile label="Operations planned" value={totals.planned} />
          <Tile label="Completed" value={totals.completed} />
          <Tile label="Partly done" value={totals.partlyDone} />
          <Tile label="Not started" value={totals.notStarted} />
          <Tile label="Good, all steps" value={totals.good} />
          <Tile label="Reject, all steps" value={totals.reject} />
        </div>
      ) : null}
      {totals ? (
        <p className="hint">
          Good and reject are added up over every operation, so a lot that passes three machines is
          counted three times. They say how much was reported, not how many pieces the plant made —
          the pieces are in the lots.
        </p>
      ) : null}

      {data?.approval ? (
        <div className="floor-card">
          <div className="panel-heading">
            <h3>Ready for upload</h3>
            <span className="badge">
              {state === 'unknown'
                ? 'NOT READ'
                : state === 'confirmed'
                  ? 'CONFIRMED'
                  : state === 'stale'
                    ? `${entries(data.confirmationState.since).toUpperCase()} SINCE`
                    : 'NOT CONFIRMED'}
            </span>
          </div>
          <p className="hint">
            {state === 'unknown'
              ? 'This screen could not be read again, so everything below it is from before. Press Refresh before you act on it.'
              : state === 'none'
                ? 'Nobody has confirmed this shift yet.'
                : state === 'confirmed'
                  ? `Confirmed by ${data.confirmation.confirmed_by_name} at ${entries(Number(data.confirmation.entries))}. Nothing has been reported since.`
                  : `Confirmed by ${data.confirmation.confirmed_by_name} at ${entries(Number(data.confirmation.entries))}. ${entries(data.confirmationState.since)} ${data.confirmationState.since === 1 ? 'has' : 'have'} been reported since — the signature is on a shift that has moved on. Read these figures and confirm again.`}
          </p>
          {may ? (
            <div className="filters">
              <label>
                Note (optional)
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Two lots carried to B shift"
                />
              </label>
              <button
                type="button"
                disabled={
                  busy || state === 'confirmed' || state === 'unknown' || data.reconciles === false
                }
                onClick={() => void confirm()}
              >
                Confirm this shift
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="panel-heading">
        <h3>Operations</h3>
        <span className="badge">{data?.rows?.length ?? 0}</span>
      </div>
      <table>
        <caption className="sr-only">Every operation of this revision and what came off it</caption>
        <thead>
          <tr>
            <th scope="col">Lot</th>
            <th scope="col">Step</th>
            <th scope="col">State</th>
            <th scope="col">Planned</th>
            <th scope="col">To make</th>
            <th scope="col">Good</th>
            <th scope="col">Reject</th>
            <th scope="col">Still open</th>
            <th scope="col">Time taken</th>
          </tr>
        </thead>
        <tbody>
          {(data?.rows ?? []).map((row: any) => (
            <tr key={`${row.lotId}|${row.sequence}`}>
              <td>{row.lotId}</td>
              <td>
                {row.sequence} · {row.operationCode}
              </td>
              <td>
                {row.state === 'completed'
                  ? 'Completed'
                  : row.state === 'partly_done'
                    ? 'Partly done'
                    : 'Not started'}
              </td>
              <td>{row.planned}</td>
              <td>{row.toMake}</td>
              <td>{row.good}</td>
              <td>{row.reject}</td>
              <td>{row.open}</td>
              <td className="took">
                {took(row)}
                {/* The clock of the floor, not of the plan: where a run is still open or the
                    operation was never started, there is no duration to report. */}
                {row.runs > 1 ? <div className="cell-sub">over {row.runs} runs</div> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {data?.held?.length ? (
        <p className="hint">
          Held for materials, and offered to no machine:{' '}
          {data.held.map((h: any) => `${h.lotId} (${h.reason})`).join(', ')}.
        </p>
      ) : null}

      {data?.carry?.rows?.length ? (
        <>
          <div className="panel-heading">
            <h3>To carry into the next shift</h3>
            <span className="badge">{data.carry.totals.operations}</span>
          </div>
          <p className="hint">
            {data.carry.totals.operations}{' '}
            {data.carry.totals.operations === 1 ? 'operation' : 'operations'} on{' '}
            {data.carry.totals.lots} {data.carry.totals.lots === 1 ? 'lot' : 'lots'},{' '}
            {data.carry.totals.quantity} still to make. Opening the next shift is approving its
            schedule — this is the list that schedule has to contain.
          </p>
          <table>
            <caption className="sr-only">Unfinished work</caption>
            <thead>
              <tr>
                <th scope="col">Lot</th>
                <th scope="col">Step</th>
                <th scope="col">Still open</th>
              </tr>
            </thead>
            <tbody>
              {data.carry.rows.map((row: any) => (
                <tr key={`carry-${row.lotId}|${row.sequence}`}>
                  <td>{row.lotId}</td>
                  <td>
                    {row.sequence} · {row.operationCode}
                  </td>
                  <td>{row.open}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}

      {data?.history?.length ? (
        <>
          <div className="panel-heading">
            <h3>Confirmations</h3>
            <span className="badge">{data.history.length}</span>
          </div>
          <table>
            <caption className="sr-only">Every confirmation of this plant's shifts</caption>
            <thead>
              <tr>
                <th scope="col">No.</th>
                <th scope="col">Shift</th>
                <th scope="col">Revision</th>
                <th scope="col">At entries</th>
                <th scope="col">Completed</th>
                <th scope="col">Partly</th>
                <th scope="col">Not started</th>
                <th scope="col">Confirmed</th>
              </tr>
            </thead>
            <tbody>
              {data.history.map((row: any) => (
                <tr key={row.id}>
                  <td>CF-{row.confirmation_no}</td>
                  <td>
                    {row.shift_date} · {row.shift_sequence}
                  </td>
                  <td>{row.revision}</td>
                  <td>{row.entries}</td>
                  <td>{row.completed}</td>
                  <td>{row.partly_done}</td>
                  <td>{row.not_started}</td>
                  <td>
                    {new Date(row.confirmed_at).toLocaleString([], {
                      dateStyle: 'short',
                      timeStyle: 'short',
                    })}
                    {row.confirmed_by_name ? ` · ${row.confirmed_by_name}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </section>
  );
}
