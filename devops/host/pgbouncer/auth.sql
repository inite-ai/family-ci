-- The auth user pgbouncer looks product roles up with (README, "The auth user").
-- Run once per Postgres server pgbouncer fronts, as a superuser, in every
-- database listed in pgbouncer.ini (the function lives in each database).
-- Then set its password (ALTER ROLE pgbouncer_auth PASSWORD '...') and write its verifier to
-- /opt/pgbouncer/userlist.txt (README, step 2).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pgbouncer_auth') THEN
    CREATE ROLE pgbouncer_auth LOGIN;
  END IF;
END
$$;

CREATE SCHEMA IF NOT EXISTS pgbouncer AUTHORIZATION pgbouncer_auth;

CREATE OR REPLACE FUNCTION pgbouncer.get_auth(p_usename text)
RETURNS TABLE(usename name, passwd text)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT s.usename, s.passwd FROM pg_shadow s
  WHERE s.usename = p_usename AND NOT s.usesuper;
$$;

REVOKE ALL ON FUNCTION pgbouncer.get_auth(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pgbouncer.get_auth(text) TO pgbouncer_auth;
