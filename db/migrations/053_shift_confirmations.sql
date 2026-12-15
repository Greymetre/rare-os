-- AV-13.5 the planner's signature on a shift: "these are the figures, they may go upstream".
--
-- Everything the signature is about is derived -- planned against completed, partly done and not
-- started, summed from `operation_reports` every time it is drawn. So this table does not store
-- the report. It stores that somebody **read** one and said yes, and enough about what they were
-- looking at to tell later whether they are still saying yes:
--
--   * `entries` -- how many reporting entries the shift had when it was confirmed.
--
-- That one number is the whole mechanism. An entry reported afterwards does not quietly change
-- the confirmation and does not invalidate the figures; it makes the signature a statement about
-- a shift that no longer exists, and the screen says so: "4 entries have been reported since this
-- was confirmed." Re-confirming writes another row. Nothing is ever rewritten, so what somebody
-- signed at 14:05 stays readable after the shift has moved on -- which is the only reason to have
-- a signature at all.
--
-- A confirmation belongs to the **shift**, not to the revision: a re-plan (AV-13.4) writes a new
-- revision mid-shift, and it would be absurd for that to erase the fact that the figures were
-- agreed. `approval_id` records which revision was current when the pen touched the paper.

CREATE TABLE shift_confirmations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid NOT NULL,
  confirmation_no bigint NOT NULL,
  approval_id uuid NOT NULL,
  shift_date date NOT NULL,
  shift_sequence smallint NOT NULL CHECK (shift_sequence BETWEEN 1 AND 10),
  -- What was on the screen. Kept so the signature can be read back without re-deriving a shift
  -- that has since been reported on further -- not as the source of any figure anybody acts on.
  entries integer NOT NULL CHECK (entries >= 0),
  operations integer NOT NULL CHECK (operations >= 0),
  completed integer NOT NULL CHECK (completed >= 0),
  partly_done integer NOT NULL CHECK (partly_done >= 0),
  not_started integer NOT NULL CHECK (not_started >= 0),
  good_quantity numeric(18,4) NOT NULL CHECK (good_quantity >= 0),
  reject_quantity numeric(18,4) NOT NULL CHECK (reject_quantity >= 0),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  confirmed_by uuid,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  -- The arithmetic the planner was shown has to hold in the row itself. A confirmation whose
  -- parts do not add up to its plan is a signature on a report nobody could have read.
  CHECK (operations = completed + partly_done + not_started),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, confirmation_no),
  -- Confirming twice with nothing reported in between is the same confirmation, and two planners
  -- pressing it together is a race the database settles rather than the application.
  UNIQUE (tenant_id, site_id, shift_date, shift_sequence, entries),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id),
  FOREIGN KEY (tenant_id, approval_id) REFERENCES shift_approvals(tenant_id, id)
);
CREATE INDEX shift_confirmations_shift_idx
  ON shift_confirmations(tenant_id, site_id, shift_date, shift_sequence, confirmed_at DESC);

ALTER TABLE shift_confirmations ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON shift_confirmations
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- Signed or not signed. A signature that can be edited afterwards is not one.
GRANT SELECT, INSERT ON shift_confirmations TO rare_app;
