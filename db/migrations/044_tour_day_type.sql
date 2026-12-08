-- RCH-3 gap: every planned day was a field day, so the ones that are not read as nothing.
--
-- The handover's v15 note gives a planned day a **type** — field, joint work, office, training,
-- review meeting or planned leave — and two rules hang off it that cannot be stated without it:
-- "office, meeting and training days count as followed unless Attendance says absent", and a
-- minimum of one **joint working day** a month (AS-R24). This build had only a beat and a town,
-- so a day in the office was a day with no beat, which adherence read as NOT_PLANNED: the day
-- dropped out of the denominator entirely and a month spent half in training scored on half of
-- itself. A joint day could not be recorded at all.
--
-- FIELD is the default and every existing row is one, which is exactly what they were: every
-- day written before this column existed was laid out from a beat.
--
-- `joint_with` is the manager or colleague the rep is out with. It is a field rep rather than a
-- free-text name so the day can be counted from both sides later, and it is only meaningful on
-- a JOINT day — the CHECK says so rather than leaving a stale name on a day whose type changed.
ALTER TABLE tour_plan_days ADD COLUMN day_type text NOT NULL DEFAULT 'FIELD'
  CHECK (day_type IN ('FIELD','JOINT','OFFICE','TRAINING','MEETING','LEAVE'));

ALTER TABLE tour_plan_days ADD COLUMN joint_with uuid;

ALTER TABLE tour_plan_days
  ADD CONSTRAINT tour_plan_days_joint_with_type
    CHECK (joint_with IS NULL OR day_type = 'JOINT'),
  ADD CONSTRAINT tour_plan_days_joint_with_rep
    FOREIGN KEY (tenant_id, joint_with) REFERENCES field_reps(tenant_id, id);

-- A day that walks no round promises no outlets, whatever its type. The original table said
-- this of a day with no beat; now that a day may deliberately have no beat, it is said of the
-- type as well, so an office day cannot carry twelve outlets nobody will ever visit.
ALTER TABLE tour_plan_days
  ADD CONSTRAINT tour_plan_days_outlets_need_field
    CHECK (day_type IN ('FIELD','JOINT') OR (beat_id IS NULL AND outlet_count = 0));

-- The same on a change request, or an approved change could not move a field day to an office
-- day — which is the commonest reason a day moves at all.
ALTER TABLE tour_plan_changes ADD COLUMN day_type text NOT NULL DEFAULT 'FIELD'
  CHECK (day_type IN ('FIELD','JOINT','OFFICE','TRAINING','MEETING','LEAVE'));
ALTER TABLE tour_plan_changes ADD COLUMN joint_with uuid;
ALTER TABLE tour_plan_changes ADD COLUMN previous_day_type text NOT NULL DEFAULT 'FIELD'
  CHECK (previous_day_type IN ('FIELD','JOINT','OFFICE','TRAINING','MEETING','LEAVE'));
ALTER TABLE tour_plan_changes
  ADD CONSTRAINT tour_plan_changes_joint_with_type
    CHECK (joint_with IS NULL OR day_type = 'JOINT'),
  ADD CONSTRAINT tour_plan_changes_joint_with_rep
    FOREIGN KEY (tenant_id, joint_with) REFERENCES field_reps(tenant_id, id),
  ADD CONSTRAINT tour_plan_changes_outlets_need_field
    CHECK (day_type IN ('FIELD','JOINT') OR (beat_id IS NULL AND outlet_count = 0));

-- AS-R24. Zero turns the check off, for a company that does not work jointly at all.
ALTER TABLE reach_settings ADD COLUMN plan_joint_days_min integer NOT NULL DEFAULT 1
  CHECK (plan_joint_days_min BETWEEN 0 AND 31);

COMMENT ON COLUMN tour_plan_days.day_type IS
  'What the day is for. Only FIELD and JOINT walk a beat; the rest count as followed unless attendance says otherwise.';
