-- Which operation consumes a component.
--
-- A BOM has always said WHAT a lot needs and never WHEN in its own route it needs it, so the
-- material gate could only ever be one answer for the whole order: `buildJobs` reads
-- `order.material_check` once and stamps it on every operation. At Barjora that means a missing
-- roll of packing film holds cutting, quilting and bonding too -- work whose own materials are on
-- the shelf and whose machines are free. Nilkamal asked for the opposite ("make now, pack later")
-- and the answer cannot be written until the data says which operation each component belongs to.
--
-- By CODE, not by a foreign key. 013_plant_model.sql says it at the routing: "Operations are
-- ordered by sequence and identified by operation code, never by position." A key would also tie
-- the line to one routing, and a BOM is held per item while a routing is held per PLANT and
-- revision -- the same BOM is used at four plants whose routings are their own rows. The code is
-- the only name the two share.
--
-- Blank is the honest default and it changes nothing. '' means the BOM does not say, and a
-- component the BOM does not place is read as needed before the first operation -- exactly what
-- every line means today. So this migration moves no lot and releases nothing; it only gives the
-- fact somewhere to live. Every one of Nilkamal's loaded BOM lines starts blank, and stays held
-- the way it is held now until somebody says otherwise.
--
-- The pattern is the routing's own, with '' allowed on top of it, so a code that is written here
-- can always be matched against a routing operation without trimming or folding case first.
ALTER TABLE bom_lines
  ADD COLUMN operation_code text NOT NULL DEFAULT ''
    CHECK (operation_code = '' OR operation_code ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,19}$');

-- Reading a BOM back is "every line of this BOM in line order", and the per-operation material
-- check will ask the opposite question of the same table: "which lines belong to this operation".
CREATE INDEX bom_lines_operation_idx ON bom_lines(tenant_id, bom_id, operation_code)
  WHERE operation_code <> '';
