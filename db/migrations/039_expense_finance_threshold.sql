-- RCH-6 correction: a manager's approval is the end of a small claim.
--
-- The build sent every claim to two desks: a manager, then finance. The handover's own rule is
-- narrower — finance is asked only when the approved total is worth a second signature, and
-- below that the manager's pass is the approval. Two desks on a 180-rupee auto fare is not
-- control, it is a queue, and on a company whose finance desk is empty it is a dead end: the
-- claim clears the manager and then waits for a person who does not exist.
--
-- The threshold is money, not a flag, because the question a company actually answers is "above
-- what amount do we want a second pair of eyes". Zero means there is no amount low enough to
-- skip finance, which is the behaviour the build had until now, so a company that wants both
-- desks on everything sets zero and nothing changes for it.
ALTER TABLE reach_settings ADD COLUMN expense_finance_above numeric(18,2) NOT NULL DEFAULT 5000
  CHECK (expense_finance_above >= 0 AND expense_finance_above <= 99999999);
