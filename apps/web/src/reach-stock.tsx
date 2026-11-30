// RCH-9: the shelf audits, read on the desk.
//
// The rep's own screen is on the phone; this is what a manager reads afterwards. It deliberately
// shows two different numbers side by side and never adds them together:
//
//   **Out of stock** is a lost sale today at a counter that does carry the item.
//   **Not kept** is a range gap — the counter does not carry it at all. A different problem,
//   with a different owner, and usually a different answer.
//
// Neither is stored. Both are read back out of the answers by `packages/engines/stock.mjs` every
// time this screen is opened, against the price list of the day the shelf was audited. Change
// what the company sells and the history re-reads itself, which is the point.
import { useEffect, useState } from 'react';
import { useApi } from './api-client';
import { Modal } from './modal';

const today = () => new Date().toISOString().slice(0, 10);
const monthStart = (d: string) => d.slice(0, 8) + '01';

const STATE_LABEL: Record<string, string> = {
  IN_STOCK: 'In stock',
  LOW: 'Low',
  OUT: 'Out',
  NOT_KEPT: 'Not kept',
};

export function StockAudits({ csrf, refreshKey }: { csrf: string; refreshKey: number }) {
  const call = useApi(csrf);
  const [from, setFrom] = useState(monthStart(today()));
  const [to, setTo] = useState(today());
  const [rep, setRep] = useState('');
  const [rows, setRows] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [open, setOpen] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setBusy(true);
    setError('');
    const query = new URLSearchParams({ from, to });
    if (rep.trim()) query.set('rep', rep.trim());
    call('reach/stock/checks?' + query.toString())
      .then((d) => {
        if (!live) return;
        setRows(d.items ?? []);
        setTotal(d.total ?? 0);
      })
      .catch((e) => live && setError(e.message))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [from, to, rep, refreshKey]);

  const show = async (id: string) => {
    setError('');
    try {
      setOpen(await call('reach/stock/checks/' + id));
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>Shelf audits</h2>
        <span className="badge">{total}</span>
      </div>
      <p className="hint">
        What a rep found on the shelf. Out of stock and not kept are counted apart on purpose: the
        first is a lost sale at a counter that carries the item, the second is a counter that does
        not carry it at all.
      </p>

      <div className="filters">
        <label>
          From
          <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          To
          <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </label>
        <label>
          Rep code
          <input
            value={rep}
            onChange={(e) => setRep(e.target.value)}
            placeholder="every rep"
            aria-label="Rep code"
          />
        </label>
      </div>

      {error ? <p className="field-error">{error}</p> : null}

      <table>
        <caption className="sr-only">Shelf audits</caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Shop</th>
            <th scope="col">Rep</th>
            <th scope="col">Answered</th>
            <th scope="col"></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{r.checked_on}</td>
              <td>
                {r.customer_name} <span className="hint">{r.customer}</span>
              </td>
              <td>{r.rep_name || '—'}</td>
              <td>{r.note || ''}</td>
              <td>
                <button type="button" className="text-button" onClick={() => void show(r.id)}>
                  Open
                </button>
              </td>
            </tr>
          ))}
          {!rows.length && !busy ? (
            <tr>
              <td colSpan={5} className="hint">
                No shelf was audited in this period.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {open ? (
        <Modal
          title={`Shelf at ${open.customer_name} · ${open.checked_on}`}
          onClose={() => setOpen(null)}
        >
          <div className="tiles">
            <div className="tile">
              <strong>
                {open.summary.answered} of {open.summary.offered}
              </strong>
              <span>Answered</span>
            </div>
            <div className="tile">
              <strong>{open.summary.out_of_stock}</strong>
              <span>Out of stock</span>
            </div>
            <div className="tile">
              <strong>{open.summary.gaps}</strong>
              <span>Range gaps</span>
            </div>
          </div>
          {open.gaps.length ? (
            <>
              <h3>Not kept at this counter</h3>
              <ul>
                {open.gaps.map((g: any) => (
                  <li key={g.item_id}>
                    {g.item_name} <span className="hint">{g.item}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <h3>Every answer</h3>
          <table>
            <caption className="sr-only">The answers of this audit</caption>
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">Found</th>
              </tr>
            </thead>
            <tbody>
              {open.lines.map((l: any) => (
                <tr key={l.item_id}>
                  <td>
                    {l.item_name} <span className="hint">{l.item}</span>
                  </td>
                  <td>{STATE_LABEL[l.state] ?? l.state}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Modal>
      ) : null}
    </section>
  );
}
