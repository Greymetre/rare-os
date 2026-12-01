-- RCH-11: the shop that was on the round and was not called on.
--
-- The client's `RepOutlet.html` puts two buttons at the bottom of the outlet screen: "Check in
-- here" and "Skip with a reason". Everything in Reach so far implements the first one. There was
-- no storage at all for the second, and that absence is the worst of the three possible answers:
-- the plan says twelve stops, the visits say nine, and nothing anywhere says what became of the
-- other three. A rep whose beat was shut for a festival carries the missing coverage as if it
-- were their own failure, which is how a field force learns to stop telling the truth to an app.
--
-- Three decisions are written into this table.
--
-- **The reason is a fixed set, not free text.** The entire purpose of recording a skip is to be
-- able to count them: "shop closed" forty times in one town is a beat being walked on the wrong
-- day, and that is a finding. The same forty as typed sentences is something nobody will ever
-- read. `packages/engines/visit.mjs` holds the same six codes, so the phone offers exactly what
-- the column accepts and a rep is never offered a choice the database will refuse.
--
-- **A skip is a record, never a decision.** Nothing here approves, rejects or supersedes. It is
-- not editable and not deletable, like a visit and for the same reason: it is a statement about
-- what happened, and a rep who got it wrong says so again. Whether a skip is believed is a
-- judgement a person makes later with the evidence in front of them — which is why the location
-- is kept.
--
-- **A visit beats a skip, and that is calculated.** A rep who skips a shop at eleven and calls on
-- it at four has called on it; the skip is not withdrawn and nothing is rewritten. `roundSummary`
-- reads the two together every time and counts the shop as done. There is no status column here
-- because there is no status: there is what happened, and there is what it adds up to.

CREATE TABLE visit_skips (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  customer_id uuid NOT NULL,
  rep_id uuid NOT NULL,
  -- The working day it belongs to, in the company's own zone, held as a date for exactly the
  -- reason `visits.visit_date` is: a month's coverage is then one index scan.
  skipped_on date NOT NULL,
  -- The six the engine offers. OTHER is allowed and the API requires a note with it, because
  -- "something else" followed by nothing records that a shop was missed and nothing about why.
  reason text NOT NULL CHECK (reason IN
    ('CLOSED','OWNER_ABSENT','NO_REQUIREMENT','REFUSED','UNREACHABLE','OTHER')),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  -- Where the rep stood when they said it. "The shop was closed" said from the shop's doorstep
  -- is a different statement from the same words said from the depot, and this is the only thing
  -- that tells them apart. Never required: a phone that could not get a fix still records a
  -- truthful skip, exactly as a check-in from a basement is still a visit.
  latitude numeric(9,6) CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(9,6) CHECK (longitude BETWEEN -180 AND 180),
  accuracy_m integer CHECK (accuracy_m IS NULL OR accuracy_m BETWEEN 0 AND 100000),
  source text CHECK (source IN ('DEVICE','TYPED','PIN')),
  -- How far that was from the shop's own tag, by the same `fenceVerdict` a check-in uses, so a
  -- skip and a visit can never disagree about the distance between the same two points.
  distance_m integer CHECK (distance_m IS NULL OR distance_m >= 0),
  out_of_fence boolean NOT NULL DEFAULT false,
  -- RCH-8's keystone. The device mints this before it sends and never changes it on a retry; an
  -- empty one never collides with another empty one, so every row written from the desk is
  -- unaffected. Without it a weak line turns one skip into three.
  client_ref text NOT NULL DEFAULT '' CHECK (length(client_ref) <= 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK ((latitude IS NULL) = (longitude IS NULL)),
  CHECK (latitude IS NOT NULL OR (source IS NULL AND accuracy_m IS NULL AND distance_m IS NULL)),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES trade_customers(tenant_id, id),
  FOREIGN KEY (tenant_id, rep_id) REFERENCES field_reps(tenant_id, id)
);

CREATE UNIQUE INDEX visit_skips_client_ref_idx ON visit_skips(tenant_id, client_ref)
  WHERE client_ref <> '';
-- The two reads coverage makes, matching `visits` exactly: one rep's month, one shop's history.
CREATE INDEX visit_skips_rep_date_idx ON visit_skips(tenant_id, rep_id, skipped_on);
CREATE INDEX visit_skips_customer_date_idx
  ON visit_skips(tenant_id, customer_id, skipped_on DESC);

-- Deliberately NOT unique on (rep, customer, day). A rep who finds a shutter down at eleven and
-- again at four has said something true twice, and the second attempt is worth having on record.
-- Double counting is prevented where it belongs: `roundSummary` keys by customer, so one shop
-- skipped twice is one shop skipped.

ALTER TABLE visit_skips ENABLE ROW LEVEL SECURITY;
ALTER TABLE visit_skips FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON visit_skips
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- Written once, read afterwards. No UPDATE and no DELETE, for the same reason `visits` has none:
-- a record of what happened is superseded by a later record, never rewritten.
GRANT SELECT, INSERT ON visit_skips TO rare_app;

-- No new permission. Saying "this shop was closed" is part of recording the round, which is
-- `reach.visit`, and a right of its own would be one more thing an administrator has to grant by
-- hand on a live system before a rep can do the job they were already allowed to do.
