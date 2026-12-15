-- AV-13.4 (step 2) a confirmed stop asks the planner a question; the answer is a new revision.
--
-- When a supervisor confirms a machine stop (step 1), the schedule the floor is working to has
-- become a plan for a plant that no longer exists: one lane is standing still and the work on it
-- is not going to happen when it was promised. What follows is deliberately **not** automatic.
-- The floor does not re-plan the plant, and the planner is not told to go and look at something.
-- A request is raised, it sits in the planner's inbox, and a re-plan happens only when a person
-- accepts one.
--
-- What this table stores is the **question**, never the answer:
--
--   * `baseline_approval_id` / `baseline_revision` -- the revision the floor was working to when
--     the stop was confirmed.
--   * `baseline_events` -- how many reporting entries the shift had at that moment.
--
-- The proposal itself is **not stored**. It is replayed from the approved revision, what has been
-- reported, and the lanes that are out, every time it is asked for -- the same rule as AV-13.2's
-- slips and AV-13.3's tallies. A stored proposal is a second record of a plan, and it is wrong
-- the first time anybody reports anything.
--
-- Which is exactly why Accept carries a staleness check. The planner is shown a proposal computed
-- against a revision and an entry count; Accept must be given that same pair back and is refused
-- if either has moved -- somebody approved a new revision, or the floor reported more work while
-- the planner was reading. Refusing is the only honest answer: the proposal on their screen is a
-- plan for a floor that has since changed.
--
-- Accepting writes the next `shift_approvals` revision (AV-13.1: a revision is never edited) and
-- records its id here. Nothing else about the request can change: it is answered once.

CREATE TABLE replan_requests (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid NOT NULL,
  request_no bigint NOT NULL,
  -- What raised it. One request per stop: confirming the same stop twice is not two questions.
  downtime_event_id uuid NOT NULL,
  baseline_approval_id uuid NOT NULL,
  baseline_revision integer NOT NULL CHECK (baseline_revision > 0),
  baseline_events integer NOT NULL CHECK (baseline_events >= 0),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'accepted', 'dismissed')),
  raised_by uuid,
  raised_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid,
  decided_at timestamptz,
  -- The revision Accept wrote. The proposal is not kept; this is how to read what was accepted.
  accepted_approval_id uuid,
  dismiss_reason text NOT NULL DEFAULT '' CHECK (length(dismiss_reason) <= 200),
  -- An open request has not been answered; an answered one says who answered it. Accepting names
  -- the revision it wrote, dismissing says why -- "no" without a reason is how a floor learns
  -- that reporting a stop achieves nothing.
  CHECK ((decided_at IS NULL) = (decided_by IS NULL)),
  CHECK (
    (state = 'open' AND decided_at IS NULL AND accepted_approval_id IS NULL AND dismiss_reason = '')
    OR (state = 'accepted' AND decided_at IS NOT NULL AND accepted_approval_id IS NOT NULL AND dismiss_reason = '')
    OR (state = 'dismissed' AND decided_at IS NOT NULL AND accepted_approval_id IS NULL AND dismiss_reason <> '')
  ),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, request_no),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id),
  FOREIGN KEY (tenant_id, downtime_event_id) REFERENCES downtime_events(tenant_id, id),
  FOREIGN KEY (tenant_id, baseline_approval_id) REFERENCES shift_approvals(tenant_id, id),
  FOREIGN KEY (tenant_id, accepted_approval_id) REFERENCES shift_approvals(tenant_id, id)
);

-- One open question per stop, settled by the database rather than by a read-then-write: two
-- supervisors confirming the same stop in the same moment is a race, and step 1 already lets only
-- one of them through.
CREATE UNIQUE INDEX replan_requests_one_open_per_event_idx
  ON replan_requests(tenant_id, downtime_event_id) WHERE state = 'open';
CREATE INDEX replan_requests_inbox_idx
  ON replan_requests(tenant_id, site_id, raised_at DESC) WHERE state = 'open';

ALTER TABLE replan_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON replan_requests
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- A request is raised once and answered once. The baseline it was raised against can never be
-- rewritten -- that is the whole value of it -- so UPDATE reaches only the five columns an answer
-- consists of, and DELETE reaches nothing.
GRANT SELECT, INSERT ON replan_requests TO rare_app;
GRANT UPDATE (state, decided_by, decided_at, accepted_approval_id, dismiss_reason)
  ON replan_requests TO rare_app;
