-- AV-13.4 (step 3) the paper a re-plan made wrong.
--
-- AV-13.2 deliberately records nothing when a slip is printed: a slip is derived from the
-- approved revision every time it is drawn, so printing it twice gives the same paper and no
-- record is needed to know what it says.
--
-- A re-plan breaks that, and only in one direction. The plan on the screen can be replaced; the
-- paper already walking around the plant cannot. When accepting a proposal splits a lot, the slip
-- in somebody's hand now says 60 where the plan says 22, and a second slip exists for a segment
-- nobody has printed. Neither fact is visible in the plan, because the plan is simply correct --
-- what is wrong is the paper, and the paper is not in the database.
--
-- So this table records **the paper**, not the printer: which lot's slip was reissued at which
-- revision, and why it had to be. One row per lot per revision -- printing the same slip twice is
-- the same paper, and the record is of the reissue, not of the printing.
--
-- What makes a slip stale is only what a slip says: its lot, its quantity and its route. A lot
-- that merely moved to another machine needs no new paper, because no slip ever carried a machine
-- number -- it carries the route, and both machines are the same station. Three things happen
-- instead:
--
--   * `new`        -- a segment (`~R1`) that did not exist before and has never had paper,
--   * `quantity`   -- the half left on the old machine, whose slip now says the wrong number,
--   * `withdrawn`  -- a lot the new revision no longer has, whose slip must be collected. There
--                     is nothing to print for it; the record is that somebody went and got it.

CREATE TABLE slip_reprints (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid NOT NULL,
  reprint_no bigint NOT NULL,
  -- The revision the new paper carries. A slip's own footer prints this, so the floor can see at
  -- a glance whether what it is holding is the current instruction.
  approval_id uuid NOT NULL,
  lot_id text NOT NULL CHECK (length(lot_id) BETWEEN 1 AND 60),
  kind text NOT NULL CHECK (kind IN ('new', 'quantity', 'route', 'withdrawn')),
  -- What the old paper said, so a reissue can be read back without re-deriving a revision that
  -- may itself have been superseded since.
  was_quantity numeric(18,4),
  now_quantity numeric(18,4),
  printed_by uuid,
  printed_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'withdrawn') = (now_quantity IS NULL)),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, reprint_no),
  -- One record per lot per revision. Reissuing the same paper twice is the same paper.
  UNIQUE (tenant_id, approval_id, lot_id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id),
  FOREIGN KEY (tenant_id, approval_id) REFERENCES shift_approvals(tenant_id, id)
);
CREATE INDEX slip_reprints_revision_idx ON slip_reprints(tenant_id, approval_id);

ALTER TABLE slip_reprints ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON slip_reprints
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- A reissue happened or it did not. Nothing about it can be rewritten afterwards, and nothing
-- can be deleted: this is the only record that the floor was given corrected paper.
GRANT SELECT, INSERT ON slip_reprints TO rare_app;
