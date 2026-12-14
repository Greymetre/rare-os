-- AV-13.1 the approved shift: a frozen copy of what the floor was told to do.
-- * Why a copy and not a view over schedule_operations. A schedule lives with its planning run,
--   and a run's schedule rows are deleted once it is neither the plant's latest publication
--   (`prunedSchedules` keeps `DISTINCT ON (site_id)`) nor inside the retention window
--   (`recalculateAll` keeps the newest KEEP_RUNS runs). Publishing again removes the first
--   protection and the next few calculations remove the second, so the rows an approval was
--   taken from do go away -- just not at the instant of publishing. An operator who started a
--   lot this morning would find the job gone. The approval therefore copies the rows it
--   approved; run_id and run_no are kept as a record of where the copy came from, not as
--   something to read the work back from.
-- * A revision is never edited. Approving again writes revision + 1 and leaves the old one
--   standing, so entries recorded against an earlier revision keep the rows they point at.
-- * No section column. A job's section is read through its resource (resources.section_id), the
--   same single answer the floor screens already use, so moving a machine group to another
--   section can never leave the schedule and the floor disagreeing.
-- * The material gate reaches the operator here: a lot whose order is gated or unknown is stored
--   with material_released = false and the reason, so the planner can see why it is missing while
--   the operator's list simply does not offer it.
-- * No reporting counter on the approval. The demo's staleness check counts reporting events, and
--   reporting arrives in AV-13.3; a counter invented now would pin a shape that milestone has to
--   choose. revision and approved_at are enough to say which plan an entry was made against.

CREATE TABLE shift_approvals (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid NOT NULL,
  -- Rises by one per plant, across shifts, exactly as the demo's book revision does.
  revision integer NOT NULL CHECK (revision BETWEEN 1 AND 1000000),
  shift_date date NOT NULL,
  shift_sequence smallint NOT NULL CHECK (shift_sequence BETWEEN 1 AND 10),
  shift_name text NOT NULL CHECK (length(shift_name) BETWEEN 1 AND 40),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  run_id uuid NOT NULL,
  run_no bigint NOT NULL,
  approved_by uuid,
  approved_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, site_id, revision),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id)
);
CREATE INDEX shift_approvals_latest_idx ON shift_approvals(tenant_id, site_id, revision DESC);
CREATE INDEX shift_approvals_shift_idx ON shift_approvals(tenant_id, site_id, shift_date, shift_sequence);

CREATE TABLE shift_jobs (
  tenant_id uuid NOT NULL,
  approval_id uuid NOT NULL,
  -- parent_lot is the production order's own lot. lot_id is the same until a re-plan splits
  -- remaining work onto another lane (AV-13.4 writes the '~R1' segments), so the two are stored
  -- apart from the start rather than parsed out of one string later.
  parent_lot text NOT NULL CHECK (length(parent_lot) BETWEEN 1 AND 60),
  lot_id text NOT NULL CHECK (length(lot_id) BETWEEN 1 AND 60),
  sequence integer NOT NULL CHECK (sequence >= 0),
  operation_code text NOT NULL CHECK (length(operation_code) BETWEEN 1 AND 40),
  resource_id uuid NOT NULL,
  machine integer NOT NULL CHECK (machine BETWEEN 1 AND 999),
  production_order_id uuid NOT NULL,
  quantity numeric(18,4) NOT NULL CHECK (quantity > 0),
  planned_start timestamptz NOT NULL,
  planned_finish timestamptz NOT NULL,
  material_released boolean NOT NULL,
  gate_reason text NOT NULL DEFAULT '' CHECK (length(gate_reason) <= 200),
  -- A released job carries no reason, and a held one must say why it is held.
  CHECK ((material_released AND gate_reason = '') OR (NOT material_released AND gate_reason <> '')),
  CHECK (planned_finish >= planned_start),
  PRIMARY KEY (tenant_id, approval_id, lot_id, sequence),
  FOREIGN KEY (tenant_id, approval_id) REFERENCES shift_approvals(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX shift_jobs_lane_idx ON shift_jobs(tenant_id, approval_id, resource_id, machine, planned_start);
CREATE INDEX shift_jobs_parent_idx ON shift_jobs(tenant_id, approval_id, parent_lot, sequence);

DO $$ DECLARE tbl text; BEGIN
 FOREACH tbl IN ARRAY ARRAY['shift_approvals','shift_jobs'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
 EXECUTE format($policy$CREATE POLICY tenant_scope ON %I USING(tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)$policy$, tbl);
 END LOOP;
END $$;

-- An approval and its jobs are a record of what was agreed: written once, never updated.
GRANT SELECT, INSERT ON shift_approvals TO rare_app;
GRANT SELECT, INSERT ON shift_jobs TO rare_app;
