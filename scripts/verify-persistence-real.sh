#!/bin/bash
# Fase 6A: pruebas de persistencia contra PostgreSQL, PostgREST y MongoDB reales y aislados (Docker local, datos ficticios).
# No usa credenciales ni servicios remotos; los puertos solo escuchan en 127.0.0.1. Uso: bash scripts/verify-persistence-real.sh
set -e
cd "$(dirname "$0")/.."
N=sixseven-p6a; PGP=55432; RP=53000; MP=57017
cleanup() { docker rm -f $N-pg $N-rest $N-mongo >/dev/null 2>&1 || true; docker network rm $N >/dev/null 2>&1 || true; }
cleanup; [ -z "$KEEP" ] && trap cleanup EXIT
docker network create $N >/dev/null
docker run -d --name $N-pg --network $N -e POSTGRES_PASSWORD=test -p 127.0.0.1:$PGP:5432 postgres:15.14 >/dev/null
docker run -d --name $N-mongo -p 127.0.0.1:$MP:27017 mongo:7.0.24 >/dev/null
for i in $(seq 60); do docker exec $N-pg pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break; sleep 1; done
sleep 4
for i in $(seq 30); do docker exec $N-mongo mongosh --quiet --eval 'db.runCommand({ping:1})' >/dev/null 2>&1 && break; sleep 1; done
docker exec $N-pg psql -U postgres -c "CREATE DATABASE api_pg" -c "CREATE DATABASE sixseven_local_sandbox" >/dev/null
docker exec $N-mongo mongosh --quiet --eval 'db.getSiblingDB("sixseven_local_sandbox").createCollection("marker")' >/dev/null
docker exec $N-pg psql -U postgres -d api_pg -c "DO \$\$ BEGIN CREATE ROLE service_role NOLOGIN BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$;" >/dev/null
docker run -d --name $N-rest --network $N -p 127.0.0.1:$RP:3000 -e PGRST_DB_URI="postgres://postgres:test@$N-pg:5432/api_pg" -e PGRST_DB_SCHEMAS=public \
  -e PGRST_DB_ANON_ROLE=service_role -e PGRST_JWT_SECRET="$(printf 'x%.0s' $(seq 40))" postgrest/postgrest:v12.2.3 >/dev/null
export REAL_DB_SANDBOX=sixseven-p6a-local-sandbox REAL_PG_URL="postgres://postgres:test@127.0.0.1:$PGP/postgres" REAL_POSTGREST_URL="http://127.0.0.1:$RP" REAL_MONGO_URI="mongodb://127.0.0.1:$MP/?directConnection=true"
# Incluye las dos pruebas de aceptación del DDM con el instalador definitivo (apiAcceptance, catalogHorizontal.local); argumentos extra filtran.
npx vitest run tests/persistence-real tests/clean-install-real/apiAcceptance.test.ts tests/clean-install-real/catalogHorizontal.local.test.ts "$@"
