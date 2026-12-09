-- AV-13.0 shop floor sections, roles and posting (Nilkamal v16.14 operator views, 17-Nov-2026).
-- * A section is a plant-level band of the route: Spring unit, Foam, Quilting and decorative,
--   Panel preparation, Quilt panel pasting, Tape edge, Inspection and packing. It groups
--   RESOURCES, not operation codes: an operator stands at a machine, and a machine is one of a
--   resource's lanes. An operation code in this build belongs to a routing, so the same code can
--   point at different resources in two routings; grouping by it would move a lane between
--   sections when somebody edits a routing.
-- * A machine is still (resource, machine number) exactly as the scheduler already names it.
--   This migration adds no machine table: inventing one would let the floor and the schedule
--   disagree about how many lanes a resource has.
-- * The four floor roles are the permission set a user holds, not a column. Planner holds
--   shopfloor.confirm, supervisor shopfloor.supervise, operator shopfloor.report with a section
--   posting, plant head shopfloor.read alone and can change nothing.
-- * A posting puts one user in one section of one plant. It references user_sites, so nobody can
--   be posted to a section of a plant they cannot open.

CREATE TABLE plant_sections (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  site_id uuid NOT NULL,
  code text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9_./-]{0,39}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  -- Route order, lowest first. Two sections may share a position; the code then breaks the tie.
  -- Uniqueness here would make reordering a plant impossible without a free number in between.
  position integer NOT NULL CHECK (position BETWEEN 1 AND 99),
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- Lets a resource's foreign key carry site_id, so a section cannot be borrowed by another plant.
  UNIQUE (tenant_id, site_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id)
);
CREATE UNIQUE INDEX plant_sections_code_idx ON plant_sections(tenant_id, site_id, lower(code));
CREATE INDEX plant_sections_order_idx ON plant_sections(tenant_id, site_id, position, lower(code));

ALTER TABLE resources
  ADD COLUMN section_id uuid,
  ADD FOREIGN KEY (tenant_id, site_id, section_id) REFERENCES plant_sections(tenant_id, site_id, id);
CREATE INDEX resources_section_idx ON resources(tenant_id, site_id, section_id) WHERE section_id IS NOT NULL;

-- One user, one section, per plant. Deleting the plant access takes the posting with it.
CREATE TABLE user_sections (
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  site_id uuid NOT NULL,
  section_id uuid NOT NULL,
  posted_by uuid,
  posted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, site_id),
  FOREIGN KEY (tenant_id, user_id, site_id) REFERENCES user_sites(tenant_id, user_id, site_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, site_id, section_id) REFERENCES plant_sections(tenant_id, site_id, id)
);
CREATE INDEX user_sections_section_idx ON user_sections(tenant_id, site_id, section_id, user_id);

DO $$ DECLARE tbl text; BEGIN
 FOREACH tbl IN ARRAY ARRAY['plant_sections','user_sections'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
 EXECUTE format($policy$CREATE POLICY tenant_scope ON %I USING(tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)$policy$, tbl);
 END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON plant_sections TO rare_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON user_sections TO rare_app;

INSERT INTO permissions(code, module, description) VALUES
('shopfloor.sections', 'Production', 'Maintain shop floor sections and post people to them'),
('shopfloor.read', 'Production', 'See the shop floor: machine lists, live floor and shift reports'),
('shopfloor.report', 'Production', 'Operator reporting: scan, start, end, quantities and stops'),
('shopfloor.supervise', 'Production', 'Confirm stops, record machine returns, close the shift and reprint a slip'),
('shopfloor.confirm', 'Production', 'Approve the shift schedule, accept a re-plan and mark a shift ready for upload')
ON CONFLICT (code) DO NOTHING;
