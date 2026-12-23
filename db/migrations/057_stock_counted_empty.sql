-- A counted empty shelf is an answer, not a missing answer.
--
-- Stock reaches this database only as a movement, and a movement could not be nothing
-- (`quantity <> 0`, `entered_quantity > 0`). So a plant and material whose position is *known* to
-- be empty had nowhere to live: it left no `stock_balances` row, and no row is read everywhere in
-- this product as "cannot validate", never as "there is none in stock". The two readings lead
-- opposite ways -- one is a question for whoever owns the data, the other is a shortage to cover --
-- and the planner was being given the wrong one.
--
-- The product has meanwhile been giving advice the database refused. `packages/engines/ddmrp.mjs`
-- says, to this day: "No stock position: this item has no stock record, so its buffer cannot be
-- checked. Post its opening stock (zero if it is really empty)." Posting it as zero failed on a
-- check constraint.
--
-- It was not a corner either. The Nilkamal pack's authoritative extract reports 285 plant-material
-- pairs only at zero; every one of them arrived as silence, and some of them are components the
-- open orders need, so "the client never sent us a position" and "the client told us there is
-- none" became the same sentence on the screen.
--
-- Zero is allowed for OPENING and for nothing else. An opening movement states the position at the
-- start of the records, and "none" is a position somebody counted. A receipt or an issue of
-- nothing is not an event, and an adjustment of nothing adjusts nothing, so those stay refused --
-- now in the application too, with a sentence, instead of as a constraint violation.
--
-- The balance trigger needs no change: it creates the row at zero and then adds the movement, so
-- an OPENING of zero leaves exactly the row that says "known, and empty".
--
-- Three constraints said a movement cannot be nothing, not two. Two are on the columns; the third
-- is the table-level rule that gives each movement type its sign, and it is the one that actually
-- refused the insert. The first run of the browser suite found it -- reading the column definitions
-- and stopping there was not enough, because the sign rule lives at the bottom of the CREATE TABLE.
ALTER TABLE stock_movements
  DROP CONSTRAINT stock_movements_quantity_check,
  DROP CONSTRAINT stock_movements_entered_quantity_check,
  DROP CONSTRAINT stock_movements_check,
  ADD CONSTRAINT stock_movements_quantity_check
    CHECK (quantity <> 0 OR movement_type = 'OPENING'),
  ADD CONSTRAINT stock_movements_entered_quantity_check
    CHECK (entered_quantity > 0 OR (entered_quantity = 0 AND movement_type = 'OPENING')),
  -- The sign rule, unchanged except that an opening may now be exactly zero.
  ADD CONSTRAINT stock_movements_check CHECK (
    (movement_type = 'OPENING' AND quantity >= 0)
    OR (movement_type = 'RECEIPT' AND quantity > 0)
    OR (movement_type = 'ISSUE' AND quantity < 0)
    OR movement_type IN ('ADJUSTMENT','REVERSAL')
  );
