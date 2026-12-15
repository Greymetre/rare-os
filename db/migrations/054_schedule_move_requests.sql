-- AV-13.7 (step 2) once a shift has started reporting, a planner's manual move is a question, not
-- a commit.
--
-- Until now `POST plants/:id/decisions/move` did the whole thing in one request: re-sequence the
-- plan, save it, record the decision. That is the right behaviour for a plant that has not started
-- working yet -- nobody is mid-operation, so nothing is taken away from anybody.
--
-- It stops being right the moment the floor begins reporting. The operators are working to an
-- approved revision; re-sequencing underneath them changes what they are holding in their hands,
-- and it does so without anybody having looked at what it costs. So from the first reported entry
-- of the current shift, the move is **raised as a request** and takes effect only when a person
-- accepts it. The gate is the entry count, not the clock: a shift with no entries has nothing to
-- disturb.
--
-- This is a sibling of AV-13.4's `replan_requests`, not an extension of it. The two questions have
-- different shapes -- one is raised by a confirmed stop and answered with a new shift revision, the
-- other is raised by a planner and answered with a saved plan and a `planning_decisions` row -- and
-- `replan_requests` earns its guarantees from `downtime_event_id` being NOT NULL and inner-joined.
-- Making that column nullable to borrow the table would throw those guarantees away to save a
-- CREATE TABLE.
--
-- What is stored here is the **question only**: which order, next to which, on which side. The
-- proposal -- the re-sequenced plan and what it costs in promises and changeover -- is replayed
-- from the live schedule every time it is read, exactly as AV-13.2's slips, AV-13.3's tallies and
-- AV-13.4's proposals are. A stored plan is a second record of one fact and is wrong as soon as
-- anybody reports anything.
--
-- Hence the baseline, and hence Accept's staleness check. The planner is shown a proposal computed
-- against a shift revision, an entry count and a calculation number; Accept must hand all three
-- back and is refused if any has moved. Refusing is the honest answer -- what is on their screen is
-- a plan for a floor that has since changed.

CREATE TABLE schedule_move_requests (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid NOT NULL,
  request_no bigint NOT NULL,
  -- The question. Order references, as the schedule names them: an inserted order's lots share
  -- their order's reference, and a reference is not always a `production_orders` row, so there is
  -- no foreign key here. Whether both are still in the schedule is decided when the proposal is
  -- replayed, which is the only moment at which the answer can be true.
  moved_order text NOT NULL CHECK (length(moved_order) BETWEEN 1 AND 60),
  target_order text NOT NULL CHECK (length(target_order) BETWEEN 1 AND 60),
  move_position text NOT NULL CHECK (move_position IN ('before', 'after')),
  CHECK (moved_order <> target_order),
  -- The baseline it was asked against. `baseline_events > 0` is the gate itself written down: a
  -- move raised against a shift that had reported nothing would have been committed, not asked.
  baseline_approval_id uuid NOT NULL,
  baseline_revision integer NOT NULL CHECK (baseline_revision > 0),
  baseline_events integer NOT NULL CHECK (baseline_events > 0),
  baseline_run_no bigint NOT NULL CHECK (baseline_run_no > 0),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'accepted', 'dismissed')),
  raised_by uuid,
  raised_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid,
  decided_at timestamptz,
  -- The decision Accept wrote. The proposal is not kept; this is how to read what was accepted.
  accepted_decision_id uuid,
  dismiss_reason text NOT NULL DEFAULT '' CHECK (length(dismiss_reason) <= 200),
  CHECK ((decided_at IS NULL) = (decided_by IS NULL)),
  CHECK (
    (state = 'open' AND decided_at IS NULL AND accepted_decision_id IS NULL AND dismiss_reason = '')
    OR (state = 'accepted' AND decided_at IS NOT NULL AND accepted_decision_id IS NOT NULL AND dismiss_reason = '')
    OR (state = 'dismissed' AND decided_at IS NOT NULL AND accepted_decision_id IS NULL AND dismiss_reason <> '')
  ),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, request_no),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id),
  FOREIGN KEY (tenant_id, baseline_approval_id) REFERENCES shift_approvals(tenant_id, id),
  FOREIGN KEY (tenant_id, accepted_decision_id) REFERENCES planning_decisions(tenant_id, id)
);

-- One open question per order. Asking twice where the same order should go is one question asked
-- twice, and the database settles it rather than a read-then-write. Two different orders may both
-- be waiting: accepting either one starts a new calculation, which makes the other stale, and
-- Accept refuses a stale proposal -- so the planner is asked again rather than told a half-truth.
CREATE UNIQUE INDEX schedule_move_requests_one_open_per_order_idx
  ON schedule_move_requests(tenant_id, site_id, moved_order) WHERE state = 'open';
CREATE INDEX schedule_move_requests_inbox_idx
  ON schedule_move_requests(tenant_id, site_id, raised_at DESC) WHERE state = 'open';

ALTER TABLE schedule_move_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON schedule_move_requests
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- Raised once, answered once. The baseline can never be rewritten -- that is the whole value of
-- it -- so UPDATE reaches only the five columns an answer consists of, and DELETE reaches nothing.
GRANT SELECT, INSERT ON schedule_move_requests TO rare_app;
GRANT UPDATE (state, decided_by, decided_at, accepted_decision_id, dismiss_reason)
  ON schedule_move_requests TO rare_app;
