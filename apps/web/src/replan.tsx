// AV-13.4 (step 2) the planner's re-plan inbox.
//
// A supervisor confirming a machine stop does not re-plan the plant; it asks a question, and this
// is where the question waits. The proposal underneath is replayed every time this screen is
// drawn -- it is never stored -- so what the planner reads is the floor as it is now, not as it
// was when the stop was confirmed.
//
// Which is why Accept sends back the two numbers the proposal was drawn against: the revision and
// how many entries the shift had reported. If either has moved while the planner was reading, the
// answer is refused rather than applied to a plant that has changed underneath it.
import { useEffect, useState } from 'react';
import { useApi } from './api-client';

type RequestRow = {
  id: string;
  request_no: number;
  state: 'open' | 'accepted' | 'dismissed';
  event_no: number;
  reason: string;
  machine: number | null;
  resource_name: string;
  started_at: string;
  expected_return_at: string;
  returned_at: string | null;
  baseline_revision: number;
  baseline_events: number;
  raised_at: string;
  raised_by_name: string | null;
  decided_by_name: string | null;
  accepted_revision: number | null;
  dismiss_reason: string;
};
type Change = {
  kind: 'split' | 'moved' | 'delayed';
  lotId: string;
  segment?: string;
  sequence: number;
  operationCode: string;
  done?: number;
  remaining?: number;
  fromMachine: number;
  toMachine: number;
  was: string;
  now: string;
  minutes?: number;
};
type Proposal = {
  request: RequestRow;
  against: { revision: number; events: number };
  changes: Change[];
  problems: string[];
  summary: { jobs: number; split: number; moved: number; delayed: number; unchanged: number };
};

const clock = (value: string | null) =>
  value ? new Date(value).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : '';
const lane = (row: { resource_name: string; machine: number | null }) =>
  `${row.resource_name}${row.machine === null ? ' · whole group' : ` · ${row.machine}`}`;

export function ReplanRequests({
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
  const [items, setItems] = useState<RequestRow[]>([]);
  const [chosen, setChosen] = useState<string>('');
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setBusy(true);
    setError('');
    call(`plants/${plantId}/replan-requests`)
      .then((d) => {
        if (!live) return;
        const rows: RequestRow[] = d.items ?? [];
        setItems(rows);
        const open = rows.find((r) => r.state === 'open');
        setChosen((was) => (rows.some((r) => r.id === was) ? was : (open?.id ?? '')));
      })
      .catch((e) => live && setError(e.message))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [plantId, refreshKey, tick]);

  useEffect(() => {
    let live = true;
    if (!chosen) {
      setProposal(null);
      return;
    }
    call(`plants/${plantId}/replan-requests/${chosen}`)
      .then((d) => live && setProposal(d))
      .catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [plantId, chosen, tick]);

  const answer = async (what: 'accept' | 'dismiss') => {
    if (!proposal) return;
    setError('');
    setNote('');
    setBusy(true);
    try {
      const d = await call(
        `plants/${plantId}/replan-requests/${proposal.request.id}/${what}`,
        'POST',
        what === 'accept'
          ? { revision: proposal.against.revision, events: proposal.against.events }
          : { reason },
      );
      setNote(d.message ?? 'Done.');
      setReason('');
      setTick((n) => n + 1);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const open = items.filter((r) => r.state === 'open');
  const request = proposal?.request ?? null;

  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>Re-plan requests</h2>
        <span className="badge">{open.length}</span>
      </div>
      <p className="hint">
        A supervisor confirmed a machine stop, so the plan the floor is working to no longer matches
        the plant. Nothing has been changed: this is the question. Accepting one approves the next
        revision from the proposal below — what is already reported stays reported, and only what
        the stop forces moves.
      </p>
      {error ? (
        <div className="error" role="alert">
          {error}
        </div>
      ) : null}
      {note ? <p role="status">{note}</p> : null}

      <table>
        <caption className="sr-only">Re-plan requests raised by confirmed machine stops</caption>
        <thead>
          <tr>
            <th scope="col">Request</th>
            <th scope="col">Machine</th>
            <th scope="col">Reason</th>
            <th scope="col">Raised</th>
            <th scope="col">Against</th>
            <th scope="col">Answer</th>
            <th scope="col"></th>
          </tr>
        </thead>
        <tbody>
          {items.map((row) => (
            <tr key={row.id}>
              <td>RQ-{row.request_no}</td>
              <td>{lane(row)}</td>
              <td>
                DT-{row.event_no} · {row.reason}
              </td>
              <td>
                {clock(row.raised_at)}
                {row.raised_by_name ? ` · ${row.raised_by_name}` : ''}
              </td>
              <td>
                Revision {row.baseline_revision} · {row.baseline_events} entries
              </td>
              <td>
                {row.state === 'open'
                  ? 'Waiting'
                  : row.state === 'accepted'
                    ? `Revision ${row.accepted_revision} · ${row.decided_by_name ?? ''}`
                    : `Left as it is · ${row.dismiss_reason}`}
              </td>
              <td>
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() => setChosen(row.id)}
                >
                  {chosen === row.id ? 'Reading' : 'Read'}
                </button>
              </td>
            </tr>
          ))}
          {!items.length && !busy ? (
            <tr>
              <td colSpan={7} className="hint">
                No machine stop has asked for a re-plan.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>

      {proposal && request ? (
        <div className="floor-card">
          <div className="panel-heading">
            <h3>
              RQ-{request.request_no} · {lane(request)}
            </h3>
            <span className="badge">
              REVISION {proposal.against.revision} · {proposal.against.events} ENTRIES
            </span>
          </div>
          {proposal.problems.map((p) => (
            <p key={p} className="error" role="alert">
              {p}
            </p>
          ))}
          <p className="hint">
            {proposal.summary.moved} moved to another machine, {proposal.summary.split} split into a
            segment, {proposal.summary.delayed} pushed later, {proposal.summary.unchanged} left
            alone.{' '}
            {request.returned_at
              ? 'That machine is back, so the proposal plans around the time it lost, not a machine still standing still.'
              : 'That machine is still down; the proposal plans around when it is expected back.'}
          </p>
          <table>
            <caption className="sr-only">What this proposal changes</caption>
            <thead>
              <tr>
                <th scope="col">Lot</th>
                <th scope="col">Step</th>
                <th scope="col">What changes</th>
                <th scope="col">Machine</th>
                <th scope="col">Was</th>
                <th scope="col">Becomes</th>
              </tr>
            </thead>
            <tbody>
              {proposal.changes.map((c) => (
                <tr key={`${c.lotId}|${c.sequence}|${c.kind}`}>
                  <td>{c.lotId}</td>
                  <td>
                    {c.sequence} · {c.operationCode}
                  </td>
                  <td>
                    {c.kind === 'split'
                      ? `${c.done} made here, ${c.remaining} moved as ${c.segment}`
                      : c.kind === 'moved'
                        ? 'Moved to another machine'
                        : `Starts ${c.minutes} minute(s) later`}
                  </td>
                  <td>
                    {c.fromMachine === c.toMachine
                      ? c.fromMachine
                      : `${c.fromMachine} → ${c.toMachine}`}
                  </td>
                  <td>{clock(c.was)}</td>
                  <td>{clock(c.now)}</td>
                </tr>
              ))}
              {!proposal.changes.length ? (
                <tr>
                  <td colSpan={6} className="hint">
                    This stop changes nothing in the plan. Leave it as it is.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
          {may && request.state === 'open' ? (
            <div className="filters">
              <button
                type="button"
                disabled={busy || !proposal.changes.length || proposal.problems.length > 0}
                onClick={() => void answer('accept')}
              >
                Approve revision {proposal.against.revision + 1}
              </button>
              <label>
                Or leave the schedule as it is, because
                <input
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="The shift ends before it matters"
                />
              </label>
              <button
                type="button"
                className="text-button"
                disabled={busy || !reason.trim()}
                onClick={() => void answer('dismiss')}
              >
                Leave it
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
