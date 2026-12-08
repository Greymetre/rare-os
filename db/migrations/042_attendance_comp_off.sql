-- RCH-2 gap: a rep called in on a holiday or a weekly off earned nothing for it.
--
-- The handover's v14 attendance note gives such a day its own code — `W+`, "worked off-day
-- (comp-off)" — and a fourth leave type, `CO`, whose balance is "quota + earned comp-offs −
-- approved − pending". This build had neither: the register settled a holiday and a week off
-- before it looked at the punch, so a Sunday spent working read as a plain weekly off. The work
-- was not merely unpaid, it was not recorded anywhere a human could see it.
--
-- Which leave type collects the earned days is a flag, not the literal code `CO`. A company
-- names its own leave types, and a build that keys behaviour off a code string breaks the first
-- time somebody calls it `COMP` or renames it in their own language. The partial unique index is
-- the point of the design: if two types were flagged, the same earned day would be added to both
-- balances and the rep would be owed it twice.
ALTER TABLE leave_types ADD COLUMN earned_from_off_days boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX leave_types_earned_idx ON leave_types(tenant_id)
  WHERE earned_from_off_days AND deleted_at IS NULL;

COMMENT ON COLUMN leave_types.earned_from_off_days IS
  'Days worked on a holiday or weekly off are added to this type''s balance. At most one per company.';
