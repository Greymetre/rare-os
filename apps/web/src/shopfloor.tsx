// AV-13.0: the shop floor's sections, and who stands in each one.
//
// A section is a band of the route — Spring unit, Foam, Quilting, Panel preparation, Quilt panel
// pasting, Tape edge, Inspection and packing. It exists for one reason: an operator at a tablet
// should see their own lanes and nobody else's. So two facts have to be true before any reporting
// screen is worth opening, and both are shown here as numbers, not as a feeling:
//
//   every machine group belongs to a section, and every operator is posted to one.
//
// A resource with no section has lanes nobody can be posted to, so its work would reach no
// operator at all. A section with no machine is an empty tablet. Both are named on this screen.
import { useEffect, useState } from 'react';
import { useApi } from './api-client';
import { Modal } from './modal';

type Section = {
  id: string;
  code: string;
  name: string;
  position: number;
  active: boolean;
  version: number;
  lanes: number;
  people: number;
};

type Resource = {
  id: string;
  code: string;
  name: string;
  machine_count: number;
  section_id: string | null;
};

const blank = { code: '', name: '', position: '' };

export function Sections({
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
  const may = permissions.includes('shopfloor.sections');
  const [items, setItems] = useState<Section[]>([]);
  const [resources, setResources] = useState<Resource[]>([]);
  const [summary, setSummary] = useState({ lanes: 0, placedLanes: 0 });
  const [unplaced, setUnplaced] = useState<string[]>([]);
  const [empty, setEmpty] = useState<string[]>([]);
  const [edit, setEdit] = useState<{ row: Section | null; form: typeof blank } | null>(null);
  const [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setBusy(true);
    setError('');
    call(`plants/${plantId}/sections`)
      .then((d) => {
        if (!live) return;
        setItems(d.items ?? []);
        setResources(d.resources ?? []);
        setSummary({ lanes: d.lanes ?? 0, placedLanes: d.placedLanes ?? 0 });
        setUnplaced(d.unplacedResources ?? []);
        setEmpty(d.empty ?? []);
      })
      .catch((e) => live && setError(e.message))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [plantId, refreshKey, tick]);

  const reload = () => setTick((n) => n + 1);

  const save = async () => {
    if (!edit) return;
    setError('');
    setFields({});
    const value = {
      code: edit.form.code.trim(),
      name: edit.form.name.trim(),
      position: edit.form.position,
    };
    try {
      const d = edit.row
        ? await call(`sections/${edit.row.id}`, 'PUT', { ...value, version: edit.row.version })
        : await call(`plants/${plantId}/sections`, 'POST', value);
      setNote(d.message ?? 'Saved.');
      setEdit(null);
      reload();
    } catch (e: any) {
      const named = Object.fromEntries(
        (e.fields ?? []).map((f: any) => [f.column, f.message]),
      ) as Record<string, string>;
      setFields(named);
      // A named field prints this sentence under its own input. Printing it above the
      // form as well put the same line on screen twice, once behind the open dialog.
      setError(Object.keys(named).length ? '' : e.message);
    }
  };

  const setStatus = async (row: Section, active: boolean) => {
    setError('');
    try {
      const d = await call(`sections/${row.id}/status`, 'PATCH', { active, version: row.version });
      setNote(d.message ?? 'Saved.');
      reload();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const assign = async (resource: Resource, sectionId: string) => {
    setError('');
    try {
      const d = await call(`plants/${plantId}/resources/${resource.id}/section`, 'PATCH', {
        section_id: sectionId || null,
      });
      setNote(d.message ?? 'Saved.');
      reload();
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>Shop floor sections</h2>
        <span className="badge">{items.length}</span>
      </div>
      <p className="hint">
        The bands of the route an operator can be posted to. An operator sees the lanes of their own
        section and nothing else, so a machine group with no section is work that reaches nobody.
      </p>

      <div className="tiles">
        <div className="tile">
          <strong>{items.length}</strong>
          <span>Sections</span>
        </div>
        <div className="tile">
          <strong>
            {summary.placedLanes} of {summary.lanes}
          </strong>
          <span>Machine lanes in a section</span>
        </div>
        <div className="tile">
          <strong>{unplaced.length}</strong>
          <span>Machine groups with no section</span>
        </div>
        <div className="tile">
          <strong>{empty.length}</strong>
          <span>Sections with no machine</span>
        </div>
      </div>

      {unplaced.length ? (
        <p className="hint">
          No section yet: {unplaced.join(', ')}. Their work would reach no operator.
        </p>
      ) : null}
      {empty.length ? (
        <p className="hint">
          No machine yet: {empty.join(', ')}. An operator posted here sees an empty list.
        </p>
      ) : null}
      {note ? <p className="hint">{note}</p> : null}
      {error ? <p className="field-error">{error}</p> : null}

      {may ? (
        <p>
          <button type="button" onClick={() => setEdit({ row: null, form: { ...blank } })}>
            Add a section
          </button>
        </p>
      ) : null}

      <table>
        <caption className="sr-only">Shop floor sections</caption>
        <thead>
          <tr>
            <th scope="col">Route position</th>
            <th scope="col">Code</th>
            <th scope="col">Name</th>
            <th scope="col">Machine lanes</th>
            <th scope="col">People posted</th>
            <th scope="col">Status</th>
            <th scope="col"></th>
          </tr>
        </thead>
        <tbody>
          {items.map((row) => (
            <tr key={row.id}>
              <td>{row.position}</td>
              <td>{row.code}</td>
              <td>{row.name}</td>
              <td>{row.lanes}</td>
              <td>{row.people}</td>
              <td>{row.active ? 'Active' : 'Inactive'}</td>
              <td>
                {may ? (
                  <>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() =>
                        setEdit({
                          row,
                          form: { code: row.code, name: row.name, position: String(row.position) },
                        })
                      }
                    >
                      Edit
                    </button>{' '}
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => void setStatus(row, !row.active)}
                    >
                      {row.active ? 'Deactivate' : 'Activate'}
                    </button>
                  </>
                ) : null}
              </td>
            </tr>
          ))}
          {!items.length && !busy ? (
            <tr>
              <td colSpan={7} className="hint">
                This plant has no sections yet. Add the bands of its route.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>

      <div className="panel-heading">
        <h2>Which section each machine group is in</h2>
      </div>
      <p className="hint">
        A machine is one lane of a machine group, named the way the schedule names it. Setting the
        group's section puts all its lanes in that section at once.
      </p>
      <table>
        <caption className="sr-only">Machine groups and their sections</caption>
        <thead>
          <tr>
            <th scope="col">Code</th>
            <th scope="col">Machine group</th>
            <th scope="col">Lanes</th>
            <th scope="col">Section</th>
          </tr>
        </thead>
        <tbody>
          {resources.map((r) => (
            <tr key={r.id}>
              <td>{r.code}</td>
              <td>{r.name}</td>
              <td>{r.machine_count}</td>
              <td>
                {may ? (
                  <select
                    value={r.section_id ?? ''}
                    aria-label={`Section for ${r.code}`}
                    onChange={(e) => void assign(r, e.target.value)}
                  >
                    <option value="">No section</option>
                    {items
                      .filter((s) => s.active)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.position}. {s.name}
                        </option>
                      ))}
                  </select>
                ) : (
                  (items.find((s) => s.id === r.section_id)?.name ?? 'No section')
                )}
              </td>
            </tr>
          ))}
          {!resources.length && !busy ? (
            <tr>
              <td colSpan={4} className="hint">
                This plant has no active machine groups.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>

      {edit ? (
        <Modal
          title={edit.row ? `Section ${edit.row.code}` : 'Add a section'}
          onClose={() => setEdit(null)}
        >
          <label>
            Section code
            <input
              value={edit.form.code}
              disabled={!!edit.row}
              onChange={(e) => setEdit({ ...edit, form: { ...edit.form, code: e.target.value } })}
            />
          </label>
          {fields.code ? <p className="field-error">{fields.code}</p> : null}
          <label>
            Name
            <input
              value={edit.form.name}
              onChange={(e) => setEdit({ ...edit, form: { ...edit.form, name: e.target.value } })}
            />
          </label>
          {fields.name ? <p className="field-error">{fields.name}</p> : null}
          <label>
            Route position
            <input
              type="number"
              min={1}
              max={99}
              value={edit.form.position}
              onChange={(e) =>
                setEdit({ ...edit, form: { ...edit.form, position: e.target.value } })
              }
            />
          </label>
          <p className="hint">
            Lowest first. Leave gaps (10, 20, 30) so a new section can go between two without
            renumbering the plant.
          </p>
          {fields.position ? <p className="field-error">{fields.position}</p> : null}
          <p>
            <button type="button" onClick={() => void save()}>
              Save
            </button>
          </p>
        </Modal>
      ) : null}
    </section>
  );
}

// Who stands where. A posting is one person, one section, one plant: the operator view has no
// meaning for somebody in two sections at once, and a shared tablet already answers "which lane".
export function SectionPostings({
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
  const may = permissions.includes('shopfloor.sections');
  const [rows, setRows] = useState<any[]>([]);
  const [sections, setSections] = useState<Section[]>([]);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setBusy(true);
    setError('');
    Promise.all([call(`plants/${plantId}/section-postings`), call(`plants/${plantId}/sections`)])
      .then(([posted, master]) => {
        if (!live) return;
        setRows(posted.items ?? []);
        setSections((master.items ?? []).filter((s: Section) => s.active));
      })
      .catch((e) => live && setError(e.message))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [plantId, refreshKey, tick]);

  const change = async (row: any, sectionId: string) => {
    setError('');
    try {
      const d = sectionId
        ? await call(`plants/${plantId}/section-postings/${row.user_id}`, 'PUT', {
            section_id: sectionId,
          })
        : await call(`plants/${plantId}/section-postings/${row.user_id}`, 'DELETE');
      setNote(d.message ?? 'Saved.');
      setTick((n) => n + 1);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const reporters = rows.filter((r) => r.reports);
  const postedCount = reporters.filter((r) => r.section_id).length;

  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>Section postings</h2>
        <span className="badge">{postedCount}</span>
      </div>
      <p className="hint">
        Everyone with access to this plant. Only people whose role can report work may be posted —
        posting anyone else would put a tablet in front of somebody who cannot press Start.
      </p>

      <div className="tiles">
        <div className="tile">
          <strong>
            {postedCount} of {reporters.length}
          </strong>
          <span>Operators posted</span>
        </div>
        <div className="tile">
          <strong>{sections.length}</strong>
          <span>Active sections</span>
        </div>
      </div>

      {note ? <p className="hint">{note}</p> : null}
      {error ? <p className="field-error">{error}</p> : null}

      <table>
        <caption className="sr-only">Section postings</caption>
        <thead>
          <tr>
            <th scope="col">Person</th>
            <th scope="col">Email</th>
            <th scope="col">Can report work</th>
            <th scope="col">Section</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.user_id}>
              <td>
                {r.name}
                {r.active ? '' : ' (deactivated)'}
              </td>
              <td>{r.email}</td>
              <td>{r.reports ? 'Yes' : 'No'}</td>
              <td>
                {may && r.reports && r.active ? (
                  <select
                    value={r.section_id ?? ''}
                    aria-label={`Section for ${r.name}`}
                    onChange={(e) => void change(r, e.target.value)}
                  >
                    <option value="">Not posted</option>
                    {sections.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.position}. {s.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  (r.section_name ?? 'Not posted')
                )}
              </td>
            </tr>
          ))}
          {!rows.length && !busy ? (
            <tr>
              <td colSpan={4} className="hint">
                Nobody has access to this plant yet.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </section>
  );
}
