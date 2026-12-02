#!/bin/bash
# Journal de órdenes por almacén: pruebas contra PostgreSQL, PostgREST y MongoDB LOCALES, EFÍMEROS y aislados (Docker, datos sintéticos).
# No usa credenciales ni servicios remotos; los puertos solo escuchan en 127.0.0.1. No carga archivos .env.
# Solo crea y elimina los contenedores y la red «sixseven-journal» de este script; no toca recursos ajenos.
# No forma parte del conjunto acreditado del instalador y no lo invoca.
# Uso: bash scripts/verify-order-journal-local.sh      (KEEP=1 conserva los contenedores para inspección)
set -e
cd "$(dirname "$0")/.."
N=${JOURNAL_RUN_PREFIX:-sixseven-journal}; PGP=${JOURNAL_PG_PORT:-55452}; RP=${JOURNAL_REST_PORT:-53020}; MP=${JOURNAL_MONGO_PORT:-57037}
[[ "$N" =~ ^sixseven-[a-z0-9-]+$ ]] || { echo 'Prefijo local invalido'; exit 2; }
for port in "$PGP" "$RP" "$MP"; do [[ "$port" =~ ^[0-9]+$ ]] && [ "$port" -ge 1024 ] && [ "$port" -le 65535 ] || exit 2; done
export CI_PG_IMAGE=postgres:15.14 CI_MONGO_IMAGE=mongo:7.0.24 CI_REST_IMAGE=postgrest/postgrest:v12.2.3
cleanup() { docker rm -f $N-pg $N-rest $N-mongo >/dev/null 2>&1 || true; docker network rm $N >/dev/null 2>&1 || true; }
for name in $N-pg $N-rest $N-mongo; do
  if docker container inspect "$name" >/dev/null 2>&1; then echo "Recurso existente: $name; no se toca"; exit 2; fi
done
if docker network inspect "$N" >/dev/null 2>&1; then echo "Red existente: $N; no se toca"; exit 2; fi
[ -z "$KEEP" ] && trap cleanup EXIT
docker network create $N >/dev/null
docker run -d --name $N-pg --network $N -e POSTGRES_PASSWORD=test -p 127.0.0.1:$PGP:5432 $CI_PG_IMAGE >/dev/null
docker run -d --name $N-mongo -p 127.0.0.1:$MP:27017 $CI_MONGO_IMAGE >/dev/null
for i in $(seq 60); do docker exec $N-pg pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break; sleep 1; done
sleep 4
for i in $(seq 30); do docker exec $N-mongo mongosh --quiet --eval 'db.runCommand({ping:1})' >/dev/null 2>&1 && break; sleep 1; done
docker exec $N-pg psql -U postgres -c "CREATE DATABASE api_journal" >/dev/null
docker exec $N-pg psql -U postgres -d api_journal -c "DO \$\$ BEGIN CREATE ROLE service_role NOLOGIN BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$;" >/dev/null
docker run -d --name $N-rest --network $N -p 127.0.0.1:$RP:3000 -e PGRST_DB_URI="postgres://postgres:test@$N-pg:5432/api_journal" -e PGRST_DB_SCHEMAS=public \
  -e PGRST_DB_ANON_ROLE=service_role -e PGRST_JWT_SECRET="$(printf 'x%.0s' $(seq 40))" $CI_REST_IMAGE >/dev/null
sleep 3
export JOURNAL_DB_SANDBOX=sixseven-journal-local-sandbox JOURNAL_PG_URL="postgres://postgres:test@127.0.0.1:$PGP/postgres" JOURNAL_REST_URL="http://127.0.0.1:$RP" JOURNAL_MONGO_URI="mongodb://127.0.0.1:$MP/?directConnection=true"
# Incluye tests/f2a/primerAccesoSinCuenta.local.test.ts: consumidor del mismo almacén local que antes no ejecutaba ningún runner.
npx vitest run tests/journal tests/ledger tests/fills tests/f2a/primerAccesoSinCuenta.local.test.ts "$@"
