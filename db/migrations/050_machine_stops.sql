-- AV-13.4 (step 1) a breakdown is an open stop, not a number of minutes somebody typed.
--
-- AV-9 already has `downtime_events`: a planner records "this machine lost N minutes on this
-- date", and the scheduler reads the **open** ones and plans around those minutes. That shape
-- cannot answer the question the floor actually asks -- *is this lane running right now?* -- and
-- it asks somebody to know the length of a stoppage while it is still happening.
--
-- So the row keeps its place and grows a clock: when the machine stopped, when it is expected
-- back, who confirmed it, and when it actually came back. The rules that follow from it:
--
--   * A lane with an open stop refuses Start. That is the point of recording one.
--   * **The expected return passing does not reopen the lane.** Only a recorded return does.
--     An expected time is a guess for the planner; a return is a fact from the floor, and a
--     machine that un-blocks itself on a guess is a machine nobody bothers to report.
--   * Minutes are **not stored** for a stop that carries a clock. They are what the clock says:
--     until the expected return while it is open, until the recorded return once it is closed.
--     One query derives them (`schedule-db.mjs`), so the scheduler reads what it always read and
--     no second record of the same fact exists. See AV-13.3's reports for the same rule.
--
-- The old path is untouched: a row with typed `minutes` and no clock is still valid, still open
-- or closed, and still reaches the scheduler exactly as before. AV-6 to AV-9 do not move.

ALTER TABLE downtime_events
  -- The clock. All four are null on a row recorded the AV-9 way.
  ADD COLUMN started_at timestamptz,
  ADD COLUMN expected_return_at timestamptz,
  ADD COLUMN returned_at timestamptz,
  -- A supervisor's confirmation is what turns an operator's report into something the planner is
  -- asked to act on. Reporting the stop is not confirming it.
  ADD COLUMN confirmed_by uuid,
  ADD COLUMN confirmed_at timestamptz,
  -- From the reason master (kind 'down'), not free text: a stop nobody can count by cause is a
  -- stop nobody fixes. `reason` stays NOT NULL and carries the chosen reason's name, so every
  -- screen that already prints it keeps working.
  ADD COLUMN reason_id uuid,
  ALTER COLUMN minutes DROP NOT NULL;

ALTER TABLE downtime_events
  ADD CONSTRAINT downtime_events_reason_fk
    FOREIGN KEY (tenant_id, reason_id) REFERENCES shopfloor_reasons(tenant_id, id),
  -- Either somebody typed the minutes (the AV-9 row) or the row carries a clock. Never neither:
  -- a stop that can say nothing about its length cannot be planned around.
  ADD CONSTRAINT downtime_events_measurable
    CHECK (minutes IS NOT NULL OR (started_at IS NOT NULL AND expected_return_at IS NOT NULL)),
  ADD CONSTRAINT downtime_events_expected_after_start
    CHECK (expected_return_at IS NULL OR (started_at IS NOT NULL AND expected_return_at > started_at)),
  ADD CONSTRAINT downtime_events_returned_after_start
    CHECK (returned_at IS NULL OR (started_at IS NOT NULL AND returned_at >= started_at)),
  ADD CONSTRAINT downtime_events_confirmed_pair
    CHECK ((confirmed_at IS NULL) = (confirmed_by IS NULL)),
  -- A returned machine is a closed event, and a closed event with a clock has returned. The two
  -- cannot disagree, because `state` is what the scheduler filters on.
  ADD CONSTRAINT downtime_events_returned_is_closed
    CHECK (returned_at IS NULL OR state = 'closed');

-- One open stop per lane, settled by the database for the same reason AV-13.3's runs are: two
-- tablets on one machine is a race. `machine` is null when the whole resource is out, and that
-- is a lane of its own here -- 0 -- so "the resource is out" and "machine 3 is out" do not
-- collide, and neither can be reported twice.
CREATE UNIQUE INDEX downtime_events_one_open_per_lane_idx
  ON downtime_events(tenant_id, resource_id, coalesce(machine, 0))
  WHERE started_at IS NOT NULL AND returned_at IS NULL;
CREATE INDEX downtime_events_lane_idx
  ON downtime_events(tenant_id, site_id, resource_id, machine) WHERE returned_at IS NULL;
