-- RCH-3 / RCH-1 gaps: an outlet's class, and the list a day's objective is chosen from.
--
-- 1. OUTLET CLASS. The handover grades every outlet A, B, C or D and sets the visit norm from
-- that grade: AS-R26..R29 are 4 / 2 / 1 a month, with a distributor on 2. This build had no
-- class at all and took the norm from the customer *type*, so every retailer in a territory was
-- owed the same number of calls whether it was the biggest counter in the town or the smallest.
-- A rep's round was planned, and their coverage judged, against a number that could not tell
-- those two shops apart.
--
-- The class is nullable on purpose. A company that has not graded its outlets yet keeps exactly
-- the behaviour it has today — the type's norm — and grading an outlet is what opts it in. A
-- default of 'C' would have silently re-planned every round in the system on the day it ran.
ALTER TABLE trade_customers ADD COLUMN outlet_class text
  CHECK (outlet_class IS NULL OR outlet_class IN ('A','B','C','D'));

CREATE INDEX trade_customers_class_idx ON trade_customers(tenant_id, outlet_class)
  WHERE deleted_at IS NULL AND outlet_class IS NOT NULL;

-- AS-R26..R29. The distributor's 2 is not here: a distributor is a customer *type*, and that
-- type already carries its own `visit_norm_per_month`. Putting it here as well would give one
-- shop two norms and no rule about which wins.
ALTER TABLE reach_settings ADD COLUMN visit_norm_class_a integer NOT NULL DEFAULT 4
  CHECK (visit_norm_class_a BETWEEN 0 AND 31);
ALTER TABLE reach_settings ADD COLUMN visit_norm_class_b integer NOT NULL DEFAULT 2
  CHECK (visit_norm_class_b BETWEEN 0 AND 31);
ALTER TABLE reach_settings ADD COLUMN visit_norm_class_c integer NOT NULL DEFAULT 1
  CHECK (visit_norm_class_c BETWEEN 0 AND 31);
-- The handover grades a D outlet but gives it no number. One is the lowest a visited shop can
-- be owed, and a company that means zero can say so.
ALTER TABLE reach_settings ADD COLUMN visit_norm_class_d integer NOT NULL DEFAULT 1
  CHECK (visit_norm_class_d BETWEEN 0 AND 31);

COMMENT ON COLUMN trade_customers.outlet_class IS
  'AS-R26..R29 grade. Null means the outlet is ungraded and takes its customer type''s norm.';

-- 2. DAY OBJECTIVES. The handover keeps fourteen of them in Setup, where a company adds or
-- deactivates its own. This build had a free-text box, so "order collection", "Order Collection"
-- and "ordr collection" were three different objectives and no screen could count any of them.
--
-- The chosen row is referenced AND its name copied onto the day, which is the same bargain the
-- town already strikes with the beat: renaming an objective must not rewrite what last month's
-- plan said the rep was sent to do. The text column stays, so a day typed before this migration
-- keeps its words and a company that wants a one-off still has somewhere to put it.
CREATE TABLE tour_objectives (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  code text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9_./-]{0,39}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  -- Where it is offered. A day at a desk is not offered "order collection".
  for_field boolean NOT NULL DEFAULT true,
  for_desk boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  deleted_at timestamptz,
  deleted_by uuid,
  delete_reason text NOT NULL DEFAULT '' CHECK (length(delete_reason) <= 200),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (deleted_at IS NOT NULL OR delete_reason = ''),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX tour_objectives_code_ci_idx
  ON tour_objectives(tenant_id, lower(code)) WHERE deleted_at IS NULL;
CREATE INDEX tour_objectives_cursor_idx
  ON tour_objectives(tenant_id, lower(code) text_pattern_ops, id);

ALTER TABLE tour_plan_days ADD COLUMN objective_id uuid;
ALTER TABLE tour_plan_days
  ADD CONSTRAINT tour_plan_days_objective_ref
    FOREIGN KEY (tenant_id, objective_id) REFERENCES tour_objectives(tenant_id, id);
ALTER TABLE tour_plan_changes ADD COLUMN objective_id uuid;
ALTER TABLE tour_plan_changes
  ADD CONSTRAINT tour_plan_changes_objective_ref
    FOREIGN KEY (tenant_id, objective_id) REFERENCES tour_objectives(tenant_id, id);

ALTER TABLE tour_objectives ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON tour_objectives
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
-- Nothing here is ever deleted: an objective is deactivated or soft-deleted, because a plan
-- written last month still points at it.
GRANT SELECT, INSERT, UPDATE ON tour_objectives TO rare_app;
