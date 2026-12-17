-- Roles become editable sets of accesses, and a member can hold extra ones.
-- The keys are packages/shared/src/access.ts; a stored key that list doesn't
-- know is ignored when read, so there is no CHECK on them here.
CREATE TABLE roles (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  built_in   BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX roles_name_lower_key ON roles (lower(name));

INSERT INTO roles (id, name, built_in) VALUES
  ('manager', 'Manager', TRUE),
  ('purchaser', 'Purchaser', TRUE),
  ('ebay', 'eBay operator', TRUE);

CREATE TABLE role_access (
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  access  TEXT NOT NULL,
  PRIMARY KEY (role_id, access)
);

-- Manager has no rows: it holds every access the running build knows.
INSERT INTO role_access (role_id, access) VALUES
  ('purchaser', 'analysis.view'),
  ('purchaser', 'actions.view'),
  ('purchaser', 'orders.view'),
  ('purchaser', 'clients.view'),
  ('purchaser', 'leads_reddit.view'),
  ('purchaser', 'market.view'),
  ('purchaser', 'fleet.view'),
  ('ebay', 'ebay.view');

-- Before anything reads users: this locks the table until commit, so a write
-- by the instance still draining lands either before the backfills or after
-- the triggers exist, never between them.
ALTER TABLE users ADD COLUMN role_id TEXT REFERENCES roles(id) ON DELETE RESTRICT;
UPDATE users SET role_id = role;
ALTER TABLE users ALTER COLUMN role_id SET NOT NULL;
CREATE INDEX users_role_id_idx ON users (role_id);

CREATE TABLE member_access (
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access     TEXT NOT NULL,
  granted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, access)
);
CREATE INDEX member_access_granted_by_idx ON member_access (granted_by);

-- The flag means nothing on another role. Left on, it would come back as an
-- eBay desk nobody gave when an older build makes the member a purchaser.
UPDATE users SET ebay_access = FALSE WHERE role <> 'purchaser' AND ebay_access;

INSERT INTO member_access (user_id, access)
SELECT id, 'ebay.view' FROM users WHERE role = 'purchaser' AND ebay_access;

-- A manager previews any role now, by its id: 'tweaks.previewRole', unset for
-- none, replaces the two values of 'tweaks.rolePreview'.
UPDATE users SET preferences = (preferences - 'tweaks.rolePreview')
  || CASE WHEN preferences->>'tweaks.rolePreview' = 'as_purchaser'
       THEN '{"tweaks.previewRole": "purchaser"}'::jsonb ELSE '{}'::jsonb END
WHERE preferences ? 'tweaks.rolePreview';

-- role_id is not a foreign key: the history outlives a deleted role, which is
-- also why the name is kept beside it. role_name_before is a renamed role's
-- old name, or the role a member was moved from.
CREATE TABLE access_events (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor_id   UUID REFERENCES users(id) ON DELETE SET NULL,
  kind       TEXT NOT NULL CHECK (kind IN (
    'role_created', 'role_edited', 'role_deleted', 'member_role', 'member_extras', 'signed_out', 'mode')),
  role_id    TEXT,
  role_name  TEXT,
  role_name_before TEXT,
  user_id    UUID REFERENCES users(id) ON DELETE CASCADE,
  before     TEXT[],
  after      TEXT[]
);
CREATE INDEX access_events_user_idx ON access_events (user_id, created_at);
CREATE INDEX access_events_role_idx ON access_events (role_id, created_at);
CREATE INDEX access_events_actor_idx ON access_events (actor_id);

-- users.role stays for the checks not converted yet, and a build from before
-- this migration (draining, or rolled back to) writes nothing else. role_id
-- follows a role changed alone; role is then derived from role_id, so a custom
-- role never reads as 'manager'.
CREATE OR REPLACE FUNCTION users_role_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.role_id IS NULL THEN NEW.role_id := NEW.role; END IF;
  ELSIF NEW.role IS DISTINCT FROM OLD.role AND NEW.role_id IS NOT DISTINCT FROM OLD.role_id THEN
    NEW.role_id := NEW.role;
  END IF;
  NEW.role := CASE WHEN NEW.role_id IN ('manager', 'ebay') THEN NEW.role_id ELSE 'purchaser' END;
  -- An extra held under the old role does not follow the member to the new
  -- one. A flag this same write turns on is a new grant, and stays.
  IF TG_OP = 'UPDATE' AND NEW.role_id IS DISTINCT FROM OLD.role_id AND OLD.ebay_access THEN
    NEW.ebay_access := FALSE;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER users_role_sync BEFORE INSERT OR UPDATE OF role, role_id ON users
  FOR EACH ROW EXECUTE FUNCTION users_role_sync();

-- The extras follow the two things an older build can change: a new role
-- clears them, and ebay_access given or taken away moves 'ebay.view' with it.
-- Goes when ebay_access is dropped, except for the clearing.
CREATE OR REPLACE FUNCTION users_extras_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.role_id IS DISTINCT FROM OLD.role_id THEN
      DELETE FROM public.member_access WHERE user_id = NEW.id;
    ELSIF OLD.ebay_access AND NOT NEW.ebay_access THEN
      DELETE FROM public.member_access WHERE user_id = NEW.id AND access = 'ebay.view';
    END IF;
    IF OLD.ebay_access THEN RETURN NULL; END IF;
  END IF;
  IF NEW.ebay_access AND NEW.role = 'purchaser' THEN
    INSERT INTO public.member_access (user_id, access) VALUES (NEW.id, 'ebay.view')
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER users_extras_sync AFTER INSERT OR UPDATE OF role, role_id, ebay_access ON users
  FOR EACH ROW EXECUTE FUNCTION users_extras_sync();
