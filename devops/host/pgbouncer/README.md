# pgbouncer on the shared host

Why: each copy of a product opens its own pool. Prisma's default is
`num_cpus * 2 + 1` connections per process; a product with three replicas
and a worker on an 8-core host opens about 70, and floripa's Postgres is
already at `max_connections = 60`. pgbouncer in transaction mode lets any
number of client connections share a fixed number of server connections per
database (`pool_size`).

The standard every product follows is `docs/POSTGRES-POOLING.md`. This
directory is the host half: the compose file, the config, the auth function.
It is installed by the owner, once, as a host change (like
`devops/host/traefik/family-edge.yml`); no deploy installs or restarts it,
and it never touches traefik-global.

## Rollout, step by step (owner, on the host)

Nothing here changes a running product until step 6, and each product moves
on its own release.

1. **Copy the files.**
   `mkdir -p /opt/pgbouncer && cp compose.yml pgbouncer.ini auth.sql /opt/pgbouncer/`
   (from a checkout of inite-shared main).
2. **The auth user.** On each Postgres server pgbouncer will front, as a
   superuser, in each product database it will serve:
   `docker exec -i <postgres container> psql -U postgres -d <db> < /opt/pgbouncer/auth.sql`
   then once per server: `ALTER ROLE pgbouncer_auth PASSWORD '<a new random password>';`
   and write the verifier pgbouncer needs:
   `docker exec <postgres container> psql -U postgres -Atc "SELECT '\"' || rolname || '\" \"' || rolpassword || '\"' FROM pg_authid WHERE rolname = 'pgbouncer_auth'" > /opt/pgbouncer/userlist.txt && chmod 600 /opt/pgbouncer/userlist.txt`
   (the server's `password_encryption` must be `scram-sha-256`, the default
   since Postgres 14).
3. **The databases.** In `/opt/pgbouncer/pgbouncer.ini`, one line per product
   database under `[databases]`: `<name> = host=<postgres container> port=5432 dbname=<db> pool_size=<n>`.
   Size: the sum of `pool_size` on one server stays under its
   `max_connections` less `superuser_reserved_connections` (3) less room for
   the direct connections migrations and workers use (5 per product is
   plenty). For floripa's server at 60: about 40 in pools.
4. **Start it.** `cd /opt/pgbouncer && docker compose -p pgbouncer up -d --wait`.
   It joins `traefik-global`, where the apps and their Postgres already are,
   and answers on `pgbouncer:6432`. It publishes no host port.
5. **Check it** before any product uses it:
   `docker run --rm --network traefik-global postgres:16-alpine psql "postgresql://<product role>:<password>@pgbouncer:6432/<db>" -c 'select 1'`
   and `SHOW POOLS;` on the admin console
   (`psql -h pgbouncer -p 6432 -U pgbouncer_auth pgbouncer`, from a container on the network).
6. **One product at a time** (phase B, a release each): in its deploy env,
   - `DATABASE_URL=postgresql://<role>:<pw>@pgbouncer:6432/<db>`
   - `DIRECT_DATABASE_URL=postgresql://<role>:<pw>@<postgres container>:5432/<db>` (migrations, the deploy's `migrate` step)
   - `DATABASE_POOLER=pgbouncer`
   - `DATABASE_CONNECTION_LIMIT=5` (per process)
   and in code `prismaDatabaseUrl()` / `pgPoolOptions()` from `@inite/env`,
   `directUrl = env("DIRECT_DATABASE_URL")` in the Prisma schema (Prisma 5/6)
   or `datasource.url` / the migrate URL in `prisma.config.ts` (Prisma 7).
   Release, watch the product's errors and `SHOW POOLS;` for an hour.
7. **Rolling back a product**: set its `DATABASE_URL` back to the Postgres
   container and `DATABASE_POOLER=none`, release. pgbouncer itself can stay.

## What changes for code behind it

Transaction mode gives a client a server connection for one transaction.
Code that needs the same connection across transactions connects
`DIRECT_DATABASE_URL`: migrations, LISTEN/NOTIFY, `SET` without `LOCAL`,
temp tables kept between transactions, and session advisory locks (the
family's job lock is a lease row or a transaction-level lock, `@inite/jobs`,
which work through pgbouncer). Prisma needs `pgbouncer=true` in its URL,
which `prismaDatabaseUrl()` adds.

## Upgrades

The image is pinned by digest in `compose.yml`. A new version is a PR here
(tag and digest), then on the host: `docker compose -p pgbouncer pull && docker compose -p pgbouncer up -d --wait`.
pgbouncer restarts in under a second; clients see one failed query at most and
Prisma and pg reconnect.
