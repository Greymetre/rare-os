-- RCH-6 depth, against the 13-Oct-2026 expenses build note (v16). Five rules the handover states
-- and this build did not have. None of them is a new screen; every one of them changes what a
-- claim is allowed to say or where it goes next.
--
-- Where each number lives follows the rule this module already keeps: a number that changes an
-- **amount** belongs on the policy version, which may only start in the future and is frozen
-- once it has started, so an approved claim can never be moved by somebody editing a setting
-- today. A number that changes a claim's **route** belongs in settings, where a company can
-- change its mind without rewriting history. The finance threshold (039) went to settings by
-- that rule and the half-day share (040) went to the policy by the same one.

-- ---------- 1. The auto-approve limit (AS-R38) ----------
-- "A clean line at or under the auto-approve limit is approved on submit, logged as auto."
--
-- A route, not an amount: it decides who signs, never what is paid. Nought means no claim is
-- ever small enough to skip a signature, which is exactly what this build did before.
--
-- Read it against the claim and not the line, because this build has no per-line approve: a
-- claim is passed or returned whole, which is also why the finance threshold compares the
-- claim's allowed total. Applying a per-line limit to a whole claim would be stricter than the
-- handover in one direction and looser in the other, so the deviation is deliberate and stated.
ALTER TABLE reach_settings ADD COLUMN expense_auto_approve_upto numeric(18,2) NOT NULL DEFAULT 300
  CHECK (expense_auto_approve_upto >= 0 AND expense_auto_approve_upto <= 99999999);

-- ---------- 2. The claim window, which is not the submit window (AS-R37) ----------
-- The handover has two separate numbers: a claim window of 30 days, which is how old a spend may
-- be before it stops being claimable, and submit-within of 5 days, which is how long after the
-- period closes the claim may still be sent. This build had only the second, under a name that
-- read like the first.
--
-- An old line goes at zero rather than being refused, the same way a missing receipt does: the
-- rep's record of what they spent survives, and the sentence on the line says why it earned
-- nothing. Nought means the company sets no age limit.
ALTER TABLE reach_settings ADD COLUMN expense_line_age_days integer NOT NULL DEFAULT 30
  CHECK (expense_line_age_days BETWEEN 0 AND 365);

-- The handover's submit-within is 5 days; this build shipped 15. Only the default moves, and
-- only for a company that has not yet saved these settings. Every existing company keeps the 15
-- it was given, because shortening a live window from 15 days to 5 would silently make claims
-- unsendable that a rep is entitled to send today. It is one field on the expense settings
-- screen, so a company that wants the handover's number sets it.
ALTER TABLE reach_settings ALTER COLUMN expense_window_days SET DEFAULT 5;

-- ---------- 3. The duplicate check (AR-EXP2) ----------
-- On by default, because the handover has it on. It only ever raises a flag: a duplicate is a
-- thing for an approver to look at, never a thing the system decides.
ALTER TABLE reach_settings ADD COLUMN expense_duplicate_check boolean NOT NULL DEFAULT true;

-- ---------- 4. The most of something paid in one day (AS-R31) ----------
-- "Own vehicle: km times the vehicle rate, up to the daily km cap." The existing `cap` is per
-- line, so a rep who entered the same day twice was paid the cap twice; `period_cap` is per
-- claim, which is a fortnight and far too wide to catch it.
--
-- Stored in **units**, not money, because that is the number the client states — 150 km a day,
-- AS-R31 — and because a unit cap cannot drift out of step with the rate beside it. A money cap
-- would have to be restated for every vehicle and rewritten every time a rate moved.
--
-- It sits on the rate row with the other two caps: the cap ladder is now per line, per day, per
-- claim or month, and a company may use any of them or none.
ALTER TABLE expense_policy_rates ADD COLUMN day_units_cap numeric(18,4)
  CHECK (day_units_cap IS NULL OR day_units_cap >= 0);

-- A rate row that sets nothing at all still says nothing at all. The original constraint named
-- the three columns that existed then; it is replaced rather than added to, so a row carrying
-- only a daily cap is a row that says something.
-- Found by what it says rather than by name: the original was written without one, so its name
-- is whatever the database chose, and that is not a thing to hard-code into a migration.
DO $$
DECLARE old text;
BEGIN
  SELECT conname INTO old FROM pg_constraint
   WHERE conrelid = 'expense_policy_rates'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%period_cap IS NOT NULL%';
  IF old IS NULL THEN
    RAISE EXCEPTION 'expense_policy_rates has no "says something" check to replace';
  END IF;
  EXECUTE format('ALTER TABLE expense_policy_rates DROP CONSTRAINT %I', old);
END $$;
ALTER TABLE expense_policy_rates ADD CONSTRAINT expense_policy_rates_says_something
  CHECK (rate IS NOT NULL OR cap IS NOT NULL OR period_cap IS NOT NULL OR day_units_cap IS NOT NULL);

-- ---------- 5. A decision has a moment; the name is what may be missing ----------
--
-- AS-R38 approves a small, clean claim as it is sent. Nobody looks at it, so nobody signs it,
-- and that is the record worth keeping: approved at 14:02, by the rule, by no person. The table
-- forbade exactly that. Its check read `(manager_by IS NULL) = (manager_at IS NULL)`, which
-- pairs the two so tightly that a decision with no signer was a database error -- and so the
-- first automatic approval a company earned came back as a 500.
--
-- The half-written row that check was really there to catch is a *name with no moment*: a
-- decision somebody is recorded as having taken at no time at all. That is still refused. What
-- is now allowed is the other way round, because it is true: the moment is what makes it a
-- decision, and the name is what makes it a person's. An automatic approval has the first and
-- not the second, and a company can find every one of them by asking for exactly that --
-- `manager_at IS NOT NULL AND manager_by IS NULL` -- which is why it is worth being able to say.
--
-- The finance check moves with it for the same reason. "Finance cannot have seen a claim a
-- manager never passed" is about whether the manager stage happened, not about whether a person
-- was named in it; left as it was, the day a company sends an auto-passed claim on to finance
-- the row would be refused for having no manager's name on it.
DO $$
DECLARE old text;
BEGIN
  -- Both were written without names, so the database chose them. They are found by what they
  -- say, and a missing one is an error rather than a silent skip: this migration may not
  -- half-apply and leave a table that still refuses the rule above it.
  SELECT conname INTO old FROM pg_constraint
   WHERE conrelid = 'expense_claims'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%(manager_by IS NULL) = (manager_at IS NULL)%';
  IF old IS NULL THEN
    RAISE EXCEPTION 'expense_claims has no manager_by/manager_at pairing check to replace';
  END IF;
  EXECUTE format('ALTER TABLE expense_claims DROP CONSTRAINT %I', old);

  SELECT conname INTO old FROM pg_constraint
   WHERE conrelid = 'expense_claims'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%finance_by IS NULL%'
     AND pg_get_constraintdef(oid) LIKE '%manager_by IS NOT NULL%';
  IF old IS NULL THEN
    RAISE EXCEPTION 'expense_claims has no finance-after-manager check to replace';
  END IF;
  EXECUTE format('ALTER TABLE expense_claims DROP CONSTRAINT %I', old);
END $$;
ALTER TABLE expense_claims
  ADD CONSTRAINT expense_claims_manager_decided_at
    CHECK (manager_by IS NULL OR manager_at IS NOT NULL),
  ADD CONSTRAINT expense_claims_finance_after_manager
    CHECK (finance_by IS NULL OR manager_at IS NOT NULL);

-- ---------- 6. Nothing new is granted ----------
-- Every table touched here already carries its grants and its row-level policy from 035. This
-- migration adds columns to them and no table of its own, so there is nothing to grant and no
-- new permission: a flag an approver reads is read on the screen they already hold.
