-- Manager login (2026-12-23). Additive only. NOT applied; run by hand in the Supabase SQL editor
-- (project egmtxlijuhvwsjbrldga). Safe to run twice.
--
-- A hotel's admin adds a manager in Settings > Team with a name and a username (no email needed)
-- and copies a one-time setup link. Managers get role 'manager' (admin_users.role is free text,
-- so no change there). Setup links are rows in password_resets (docs/go-live-password-resets.sql,
-- must already be applied): hashed, single use, 7 days.
--
-- Without this SQL: Settings > Team can't list or add people ("column username does not exist"),
-- and signing in with a username answers "Invalid credentials". Signing in with an email, and
-- every existing account, keeps working exactly as before.

ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS username TEXT;

-- Usernames are stored lower-case; the index makes them unique whatever the case.
CREATE UNIQUE INDEX IF NOT EXISTS admin_users_username_lower ON admin_users (lower(username));

-- A manager may have no email. The UNIQUE on email stays (Postgres allows many NULLs).
ALTER TABLE admin_users ALTER COLUMN email DROP NOT NULL;
