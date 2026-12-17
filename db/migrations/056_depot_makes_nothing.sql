-- The other half of migration 055: a depot cannot be given things to make.
--
-- 055 stopped the screens from *offering* a depot where machines are needed. That closes the way in
-- through the app, and `PATCH plants/:id` refuses to turn a working plant into a depot. What it does
-- not close is the other direction: creating a resource, a routing or a production order at a site
-- that is already a depot. Nothing in the app leads there now, but "nothing leads there" is a
-- statement about today's screens, and there are eight places that insert these rows across five
-- schema files, plus the importers and the loaders. Guarding all eight by hand is the delete-list
-- mistake again: the ninth one gets written, nobody remembers this rule, and a depot quietly
-- acquires a machine that no screen will ever show.
--
-- So the rule is written once, where every path has to pass: the database. One function, three
-- triggers, and the invariant holds for the API, the importers, both loaders and anything written
-- next, without any of them knowing about it.
--
-- `resources`, `routings` and `production_orders` are the whole boundary. They are what it means
-- for a site to manufacture; everything else on the shop floor -- stops, reports, shift approvals,
-- re-plan requests -- hangs off a resource or an order and so is covered by not being able to have
-- one. Stock, demand, customer orders and purchase orders are deliberately NOT guarded: a depot
-- holds stock and sees demand, and that is the entire point of keeping it a site.

CREATE FUNCTION site_must_manufacture() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE site_kind text;
BEGIN
  SELECT kind INTO site_kind FROM sites WHERE id = NEW.site_id;
  -- Only 'depot' refuses. A site_id that matches no row is the foreign key's business, not this
  -- trigger's, and answering for it here would report the wrong fault.
  IF site_kind = 'depot' THEN
    RAISE EXCEPTION 'cannot create % at a depot: a depot holds stock and sees demand but does not manufacture', TG_TABLE_NAME
      USING ERRCODE = 'DP001';
  END IF;
  RETURN NEW;
END $$;

-- UPDATE OF site_id as well as INSERT: moving an existing machine or order to a depot would land in
-- exactly the same place as creating one there.
CREATE TRIGGER resources_site_manufactures BEFORE INSERT OR UPDATE OF site_id ON resources
  FOR EACH ROW EXECUTE FUNCTION site_must_manufacture();
CREATE TRIGGER routings_site_manufactures BEFORE INSERT OR UPDATE OF site_id ON routings
  FOR EACH ROW EXECUTE FUNCTION site_must_manufacture();
CREATE TRIGGER production_orders_site_manufactures BEFORE INSERT OR UPDATE OF site_id ON production_orders
  FOR EACH ROW EXECUTE FUNCTION site_must_manufacture();

-- And the same invariant read from the other side. `PATCH plants/:id` already refuses this with a
-- 409 that names what to clear first, which is the answer a person should see; this is the backstop
-- for every other way a row in `sites` can be written -- a script, a fixture, a future endpoint.
CREATE FUNCTION depot_makes_nothing() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind = 'depot' AND OLD.kind <> 'depot' AND (
       EXISTS (SELECT 1 FROM resources WHERE site_id = NEW.id)
    OR EXISTS (SELECT 1 FROM routings WHERE site_id = NEW.id)
    OR EXISTS (SELECT 1 FROM production_orders WHERE site_id = NEW.id)
  ) THEN
    RAISE EXCEPTION 'site % still has machines, routings or production orders', NEW.code
      USING ERRCODE = 'DP002';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER sites_depot_makes_nothing BEFORE UPDATE OF kind ON sites
  FOR EACH ROW EXECUTE FUNCTION depot_makes_nothing();
