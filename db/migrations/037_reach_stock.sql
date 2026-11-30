-- RCH-9: what is on the shelf, and who may say so.
--
-- The client's design for this is `RepStock.html`: the shop's name, the items the company sells
-- into a counter of that type, and against each one of four answers — in stock, low, out, or not
-- kept at all — then a shelf photo and a single save. Nothing else. This migration is that
-- screen's storage and nothing more.
--
-- **What is deliberately not here: a range.** The design annotates one item with "wants this
-- introduced at counters that never stock it. Logged as a range gap." A range gap is not a fact
-- to be written down; it is what `NOT_KEPT` means when the item is one the company prices for
-- this customer's type. It is read from the answers every time it is asked for, like every other
-- verdict in this system, so a company that changes its price list sees its gaps change with it
-- and there is no second copy to go stale.
--
-- **Why a check is never edited.** A later check at the same counter supersedes an earlier one by
-- being later; there is no status, no cancellation and no correction. What was on the shelf on
-- Tuesday was what was on the shelf on Tuesday, and a rep who got it wrong records it again. This
-- is the same reasoning that keeps a visit immutable.

CREATE TABLE stock_checks (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  customer_id uuid NOT NULL,
  rep_id uuid,
  -- The call this was taken during, when there was one. A back-office correction has no visit,
  -- and a rep who records a shelf without checking in is not refused: the evidence is kept and
  -- what a company does about it is a decision taken later by a person, exactly as with a
  -- check-in outside the fence.
  visit_id uuid,
  -- The shelf photo. `shelf` has been an allowed upload purpose since RCH-0.
  file_id uuid,
  checked_on date NOT NULL,
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  -- RCH-8's rule, applied to the one new thing a phone can queue: the device mints this before
  -- it sends and never changes it on a retry, and an empty one never collides with another empty
  -- one. Without it a weak line turns one shelf audit into three.
  client_ref text NOT NULL DEFAULT '' CHECK (length(client_ref) <= 80),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES trade_customers(tenant_id, id),
  FOREIGN KEY (tenant_id, rep_id) REFERENCES field_reps(tenant_id, id),
  FOREIGN KEY (tenant_id, visit_id) REFERENCES visits(tenant_id, id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES stored_files(tenant_id, id)
);
CREATE UNIQUE INDEX stock_checks_client_ref_idx ON stock_checks(tenant_id, client_ref)
  WHERE client_ref <> '';
CREATE INDEX stock_checks_customer_idx ON stock_checks(tenant_id, customer_id, checked_on DESC);
CREATE INDEX stock_checks_rep_idx ON stock_checks(tenant_id, rep_id, checked_on DESC);

-- One row per item answered. A check with no lines is not a check, which the API enforces; the
-- database enforces that the same item cannot be answered twice in one check, because two
-- answers for one shelf is a bug that would otherwise be read as two shelves.
CREATE TABLE stock_check_items (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  check_id uuid NOT NULL,
  line_no integer NOT NULL CHECK (line_no BETWEEN 1 AND 999),
  item_id uuid NOT NULL,
  -- The four answers the design offers, and no fifth. `NOT_KEPT` is not a missing answer: it is
  -- the rep saying this counter does not carry the item at all, which is the one that matters
  -- most and the one a blank would hide.
  state text NOT NULL CHECK (state IN ('IN_STOCK','LOW','OUT','NOT_KEPT')),
  PRIMARY KEY (tenant_id, check_id, line_no),
  -- One item answered once per check, so two answers cannot quietly read as two shelves.
  UNIQUE (tenant_id, check_id, item_id),
  FOREIGN KEY (tenant_id, check_id) REFERENCES stock_checks(tenant_id, id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES items(tenant_id, id)
);
-- Answered from the other end: every counter that does not keep this item.
CREATE INDEX stock_check_items_item_idx ON stock_check_items(tenant_id, item_id, state);

ALTER TABLE stock_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_checks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON stock_checks
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE stock_check_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_check_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON stock_check_items
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- A shelf audit is written once and read afterwards. Nothing updates it and nothing deletes it,
-- so the application is given exactly those two rights and no more. A correction is a second
-- check, which is also why no line here may be rewritten.
GRANT SELECT, INSERT ON stock_checks TO rare_app;
GRANT SELECT, INSERT ON stock_check_items TO rare_app;

-- ---------------------------------------------------------------------------
-- The other two things a rep does standing at a counter
-- ---------------------------------------------------------------------------
--
-- Collecting a KYC document and tagging where a shop actually is were both built for the desk in
-- RCH-0 and RCH-5, and both are now on the phone. Neither could be queued as it stood, for the
-- same reason an order could not before RCH-8: nothing in the content tells a retry apart from a
-- second act. A rep may photograph the same GST certificate twice, and a shop may genuinely be
-- re-tagged twice in a morning.
--
-- So both get the reference the device mints, with the partial unique index that only constrains
-- a reference that is actually there — every row written from the web has none.
--
-- The tag's own refusal is worth a sentence, because it reads like a duplicate and is not.
-- `RETAG_PENDING` means somebody has already asked to move this shop and the question is waiting
-- for a person. That is a real thing a rep has to see, so it must never be swallowed as "already
-- done" — which is exactly why the reference is checked **before** that rule, and not instead of
-- it.
ALTER TABLE kyc_documents ADD COLUMN client_ref text NOT NULL DEFAULT ''
  CHECK (length(client_ref) <= 80);
ALTER TABLE customer_geo_log ADD COLUMN client_ref text NOT NULL DEFAULT ''
  CHECK (length(client_ref) <= 80);

CREATE UNIQUE INDEX kyc_documents_client_ref_idx ON kyc_documents(tenant_id, client_ref)
  WHERE client_ref <> '';
CREATE UNIQUE INDEX customer_geo_log_client_ref_idx ON customer_geo_log(tenant_id, client_ref)
  WHERE client_ref <> '';
