-- A depot is not a plant.
--
-- Nilkamal's real data arrived on 17-Dec-2026 with all-India demand, and demand needs a site, so
-- the load wrote 70 rows into `sites`: four mattress plants and sixty-six depots, stores and
-- warehouses. Every one of them is a plant as far as this schema is concerned, because `sites` has
-- never had a way to say what a site is. The plant picker therefore offered seventy plants, and
-- Scheduler opened on "Jaipur Furn. Non Ex. Depot" -- a location with no routing, no machine and no
-- production order -- and reported "No schedule published yet". Nothing was broken; the product had
-- no way to know that the selected row was a warehouse.
--
-- `active` is the column that was already within reach, and it is the wrong one. Every plant list
-- filters on it, so clearing it on the sixty-six would have emptied the picker -- but every demand
-- and stock read is `WHERE site_id = $1`, reachable only by selecting that site, so it would also
-- have put 97% of the loaded demand out of reach. A depot holding stock and seeing demand is not
-- inactive. It is a working location that does not manufacture.
--
-- Deriving the answer -- "a site with no resources is a depot" -- was the other candidate and is
-- worse than it looks: a genuine new plant whose resources have not been imported yet would be
-- classified as a depot and quietly hidden from the very screens its setup needs. The question
-- "what kind of site is this?" has to be answered by a person, once, and written down.
--
-- Hence one column. The default is 'plant', so every existing row, every company and every plant
-- created from the Plants screen keeps the behaviour it has today; nothing is reclassified by this
-- migration. Only an explicit write makes a site a depot.

ALTER TABLE sites ADD COLUMN kind text NOT NULL DEFAULT 'plant'
  CHECK (kind IN ('plant', 'depot'));

COMMENT ON COLUMN sites.kind IS
  'plant = manufactures (routings, resources, production orders, shop floor); depot = holds stock '
  'and sees demand but does not manufacture. Screens that schedule or report work show plants only; '
  'demand and stock screens show every site.';

-- The picker used to read `ORDER BY s.id`, which is UUID order -- no order at all. With two plants
-- nobody noticed; with seventy the list is unreadable and `active[0]` lands on whichever row
-- happens to hold the lowest UUID. The list now orders by (code, id) -- `code` is what the picker
-- shows and what a planner knows a plant by, and `id` breaks ties so the keyset cursor stays
-- stable and unique.
--
-- `kind` is deliberately not part of that sort. It sorts 'depot' before 'plant', so putting it
-- first would have stood the list on its head, and an expression that reverses it cannot be
-- compared as one row-wise keyset tuple. It is a filter instead: a screen that only works at a
-- plant asks for `kind=plant`, and a screen that needs every location groups the two kinds for
-- display without the database having to order them.
--
-- One index covers the filtered list. The unfiltered one sorts a few hundred rows in memory, which
-- is not worth a second index until a company has far more sites than Nilkamal's seventy.
CREATE INDEX sites_kind_code_idx ON sites(tenant_id, kind, code, id);
