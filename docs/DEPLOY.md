# Deploying OrbytLink

Production runs on the VPS as one app container (plus the scraper and a Postgres for durable
workflows) behind Caddy, which serves
`app.orbytlink.com` over HTTPS and proxies to `127.0.0.1:3080`. Code reaches the VPS only
by `git pull` from GitHub.

## First deploy

1. On the VPS, in the checkout: `cp .env.production.example .env` and fill it in.
   Generate `SECRET_KEY` once and save it in a password manager. Without it, stored
   credentials (and every backup) are unreadable. Set `POSTGRES_PASSWORD` and put the same
   password in `DBOS_SYSTEM_DATABASE_URL`; without that URL, email sequences can't start.
2. `docker compose -f deploy-compose.yml up -d --build`
3. Check `curl -s 127.0.0.1:3080/api/health` and sign in at https://app.orbytlink.com.

The container keeps its data in the `orbytlink-gateway_orbytlink-data` volume; `docker compose down` keeps
it, `down -v` deletes it.

## Updating

```
git pull
docker compose -f deploy-compose.yml up -d --build
```

Stopping waits up to 135 s for in-flight tool calls to finish. Email sequences waiting between
emails are not affected: they live in Postgres and resume when the app starts again ("Durable
workflows on (DBOS)" in the log). A sequence step that was mid-send is retried, and an email that
already went out is found by its Message-ID rather than sent twice.

## Backups

Nightly, from the host's crontab (`crontab -e`):

```
0 3 * * * cd /root/orbytlink && docker compose -f deploy-compose.yml exec -T api node scripts/backup.mjs >> /var/log/orbytlink-backup.log 2>&1
```

It keeps the newest 14 copies in the `orbytlink-gateway_orbytlink-backups` volume. Copy them off the VPS
regularly. A backup held on the same disk does not survive losing that disk.

Postgres holds only DBOS workflow state (sequences in progress). Back it up too, so a restore
doesn't lose where each contact is:

```
15 3 * * * cd /root/orbytlink && docker compose -f deploy-compose.yml exec -T postgres pg_dump -U orbytlink -Fc orbytlink_dbos > /root/orbytlink-dbos-$(date +\%a).dump
```

Restore SQLite and Postgres from the same night. If only SQLite is restored, contacts that were
waiting resume from Postgres but may skip or repeat the step between the two backups.

To restore SQLite: stop the container, copy a backup over `/app/data/orbytlink.sqlite` (deleting
the `-wal` and `-shm` files beside it), and start it with the same `SECRET_KEY`.

## Logs

`docker compose -f deploy-compose.yml logs -f api`. Unexpected errors, failed tool calls
and failed workflow steps are logged; request bodies and credentials never are.

## Settings that matter

| Setting | Why |
| --- | --- |
| `TRUST_PROXY=uniquelocal` | Caddy reaches the container over the Docker network. `loopback` makes every sign-in fail with 426, and leaving it unset gives every user one shared rate limit. |
| `OUTBOUND_HOSTS` | Hosts the gateway may call. `*` allows any public HTTPS host; private ranges are always blocked. |
| `TOOL_TIMEOUT_MS` | Longest single upstream tool call (default 120000). |
| `DBOS_SYSTEM_DATABASE_URL` | Postgres for durable workflows (email sequences). Unset: sequences can be drafted, not started. |
