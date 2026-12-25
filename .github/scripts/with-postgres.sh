#!/usr/bin/env bash
# Per-job, loopback-only cluster on GitHub's Linux x64 runner.
set -euo pipefail
umask 077
work=$(mktemp -d)
cleanup() {
  if [[ -f "$work/db/postmaster.pid" ]]; then
    "$bin/pg_ctl" -D "$work/db" -m fast -w stop || return 1
  fi
  rm -rf -- "$work"
}
trap cleanup EXIT

# Pin the same PostgreSQL 17.12 distribution used by our integration tests.
# Verify the npm tarball before restoring its packaged library symlinks.
url='https://registry.npmjs.org/@embedded-postgres/linux-x64/-/linux-x64-17.12.0-beta.19.tgz'
digest='8N6O9R9fadbb8Fnab2DUwhjVr4zKck8+Z1kTuEKiMdPvlzySv1vVNZLCttsv3ErkIkDwvHq0eWBNi9kAmfrPcw=='
curl -fsSL --retry 3 --max-time 120 "$url" -o "$work/pg.tgz"
if [[ "$(openssl dgst -sha512 -binary "$work/pg.tgz" | openssl base64 -A)" != "$digest" ]]; then
  echo 'Unexpected PostgreSQL archive digest' >&2
  exit 1
fi
tar -xzf "$work/pg.tgz" -C "$work"
node "$work/package/scripts/hydrate-symlinks.js"
bin="$work/package/native/bin"
openssl rand -hex 24 > "$work/password"
"$bin/initdb" -D "$work/db" --locale=C -E UTF8 -U bp_test --auth=scram-sha-256 --pwfile="$work/password" >/dev/null
"$bin/pg_ctl" -D "$work/db" -l "$work/server.log" -o "-h 127.0.0.1 -p 56437 -k ''" -w start
export PGPASSWORD
PGPASSWORD=$(cat "$work/password")
export PG_TEST_URL='postgresql://bp_test@127.0.0.1:56437/postgres'
"$@"
