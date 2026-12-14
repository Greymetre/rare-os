-- AV-13.3 the operator's report: a scan, a start, and quantities at the end.
--
-- * Two tables, and deliberately only two. `report_sessions` is the clock -- who ran which lane
--   from when to when. `operation_reports` is the ledger -- what came off it, good and rejected,
--   and why anything was rejected. Time and quantity are recorded apart because they are closed
--   at different moments and read by different screens, and because a session that is still
--   running has no quantity yet.
-- * **No tally column anywhere.** How much of an operation is done, whether it is running, what
--   is still open -- every one of those is a sum over `operation_reports`, calculated on read.
--   A stored total is a second record of a fact that already exists, and the two drift.
-- * **No remake request table.** A rejected quantity with its reason is already written here;
--   "needs remaking" is that same fact read a different way, not a new one. The planner's
--   *decision* about a remake is a new fact and gets a row when that decision exists, which is
--   not this milestone. Collecting is not deciding.
-- * **No out-of-sequence request table**, for the same reason: the session carries the reason it
--   was started out of turn, and the exception list is a view over sessions.
-- * The order-level execution model of AV-6 to AV-9 (`production_orders.completed_quantity`,
--   `elapsed_work_minutes`, `execution_state`) is **not touched here**. Per-operation reporting
--   is what makes deriving those possible, but deciding when a production order counts as
--   complete is what AV-13.5 reconciles against the shift report and the upload. Changing it now
--   would pin that milestone's shape and move AV-9's cycle-time self-audit with nothing yet
--   reading the result.

-- The reasons an operator may choose. Rows, not an enum in code, because which reasons a plant
-- uses is a question for the client -- still open in the plan's section 6 -- and the answer has
-- to be editable without a deploy. 'down' is listed here so AV-13.4 adds rows, not a column.
--
-- Shaped as an ordinary master so it joins the registry in `packages/schema/masters.mjs` and
-- gets the same list, create, edit, deactivate, import and audit as every other one. That is
-- why `code` is unique per company rather than per kind, and why the seeded codes carry their
-- kind as a prefix: SEQ_CHANGEOVER and DOWN_CHANGEOVER are two different reasons.
CREATE TABLE shopfloor_reasons (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  code text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9_./-]{0,39}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  kind text NOT NULL CHECK (kind IN ('sequence', 'reject', 'down')),
  -- No soft-delete columns. A reason is taken out of use with `active`, never removed: reports
  -- that already name it have to keep reading. Removable masters are a Reach thing here, and the
  -- registry says the same -- `shopfloor_reasons` has no `deletePermission`.
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX shopfloor_reasons_code_ci_idx ON shopfloor_reasons(tenant_id, lower(code));
CREATE INDEX shopfloor_reasons_cursor_idx
  ON shopfloor_reasons(tenant_id, lower(code) text_pattern_ops, id);
CREATE INDEX shopfloor_reasons_kind_idx ON shopfloor_reasons(tenant_id, kind, active);

CREATE TABLE report_sessions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid NOT NULL,
  approval_id uuid NOT NULL,
  lot_id text NOT NULL CHECK (length(lot_id) BETWEEN 1 AND 60),
  sequence integer NOT NULL CHECK (sequence >= 0),
  -- The lane, named exactly as the scheduler and the slip name it.
  resource_id uuid NOT NULL,
  machine integer NOT NULL CHECK (machine BETWEEN 1 AND 999),
  started_by uuid,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  -- Filled only when the lot was started out of the scheduler's order. Recorded at Start,
  -- because that is the moment the operator made the choice.
  sequence_reason_id uuid,
  CHECK (ended_at IS NULL OR ended_at >= started_at),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id),
  FOREIGN KEY (tenant_id, approval_id, lot_id, sequence)
    REFERENCES shift_jobs(tenant_id, approval_id, lot_id, sequence) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, sequence_reason_id) REFERENCES shopfloor_reasons(tenant_id, id)
);
-- One lane runs one lot at a time, and the database is what says so. Two tablets on the same
-- machine, or one operator tapping Start twice, must not both open a run: an application check
-- loses that race and this index cannot.
CREATE UNIQUE INDEX report_sessions_one_open_per_lane_idx
  ON report_sessions(tenant_id, resource_id, machine)
  WHERE ended_at IS NULL;
CREATE INDEX report_sessions_operation_idx
  ON report_sessions(tenant_id, approval_id, lot_id, sequence, started_at);

CREATE TABLE operation_reports (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  session_id uuid NOT NULL,
  good_quantity numeric(18,4) NOT NULL CHECK (good_quantity >= 0),
  reject_quantity numeric(18,4) NOT NULL CHECK (reject_quantity >= 0),
  -- A rejection has to say why; a clean report must not carry a reason it did not mean.
  reject_reason_id uuid,
  CHECK ((reject_quantity > 0) = (reject_reason_id IS NOT NULL)),
  -- An entry of nothing at all is not an entry.
  CHECK (good_quantity + reject_quantity > 0),
  reported_by uuid,
  reported_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- One entry closes one session, so a run cannot be reported twice.
  UNIQUE (tenant_id, session_id),
  FOREIGN KEY (tenant_id, session_id) REFERENCES report_sessions(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, reject_reason_id) REFERENCES shopfloor_reasons(tenant_id, id)
);

DO $$ DECLARE tbl text; BEGIN
 FOREACH tbl IN ARRAY ARRAY['shopfloor_reasons','report_sessions','operation_reports'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
 EXECUTE format($policy$CREATE POLICY tenant_scope ON %I USING(tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)$policy$, tbl);
 END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON shopfloor_reasons TO rare_app;
-- What the floor reported is a record of what happened: written once, never revised. A session
-- is the one exception, and only to be closed -- so the grant is on that single column, not on
-- the row. A correction to a quantity is a new entry in AV-13.5's review, never an edit here.
GRANT SELECT, INSERT ON report_sessions TO rare_app;
GRANT UPDATE (ended_at) ON report_sessions TO rare_app;
GRANT SELECT, INSERT ON operation_reports TO rare_app;

-- A starting set of reasons, mirroring the Nilkamal demo's own lists. The client has not
-- confirmed these (plan section 6), which is exactly why they are rows: they can be corrected
-- without a deploy.
--
-- It is a function with a trigger on `tenants`, not a one-off INSERT, because a one-off INSERT
-- reaches only the companies that happen to exist the day the migration runs. Every company
-- created after it -- through the platform screen, through `scripts/seed.mjs` on a fresh
-- deployment, through the demo loader -- would have come up with an empty list, and an operator
-- cannot report a rejection or a lot taken out of turn without a reason to name. That is how the
-- first regression run of this milestone failed: the stack migrated, *then* seeded its company.
-- One definition, fired by whichever path creates the company, and the same function backfills
-- the companies that are already here.
CREATE FUNCTION seed_shopfloor_reasons(company uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$
  INSERT INTO shopfloor_reasons (id, tenant_id, kind, code, name)
  SELECT gen_random_uuid(), company, r.kind, r.code, r.name
    FROM (VALUES
      ('sequence', 'SEQ_RUSH', 'Rush order approved'),
      ('sequence', 'SEQ_MATERIAL_WAIT', 'Material waiting'),
      ('sequence', 'SEQ_CHANGEOVER', 'Changeover grouping'),
      ('sequence', 'SEQ_SUPERVISOR', 'Supervisor instruction'),
      ('reject', 'REJ_TAPE_PUCKER', 'Tape puckering'),
      ('reject', 'REJ_STITCH', 'Stitch defect'),
      ('reject', 'REJ_FABRIC', 'Fabric damage'),
      ('reject', 'REJ_SIZE', 'Size mismatch'),
      ('reject', 'REJ_OTHER', 'Other'),
      ('down', 'DOWN_NEEDLE_BAR', 'Needle bar fault'),
      ('down', 'DOWN_ELECTRICAL', 'Electrical fault'),
      ('down', 'DOWN_NO_MATERIAL', 'Material unavailable'),
      ('down', 'DOWN_CHANGEOVER', 'Changeover'),
      ('down', 'DOWN_NOT_USED', 'Not used by choice'),
      ('down', 'DOWN_NOT_RECORDED', 'Reason not recorded')
    ) AS r(kind, code, name)
   -- A company that has edited or removed one of these keeps its own list: this never restores
   -- a reason somebody deliberately took away, and never duplicates one they renamed.
   WHERE NOT EXISTS (
     SELECT 1 FROM shopfloor_reasons x WHERE x.tenant_id = company AND lower(x.code) = lower(r.code)
   );
$$;
REVOKE ALL ON FUNCTION seed_shopfloor_reasons(uuid) FROM PUBLIC;

CREATE FUNCTION shopfloor_reasons_for_new_company() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN PERFORM seed_shopfloor_reasons(NEW.id); RETURN NEW; END $$;
REVOKE ALL ON FUNCTION shopfloor_reasons_for_new_company() FROM PUBLIC;

CREATE TRIGGER tenants_shopfloor_reasons AFTER INSERT ON tenants
  FOR EACH ROW EXECUTE FUNCTION shopfloor_reasons_for_new_company();

SELECT seed_shopfloor_reasons(id) FROM tenants;
