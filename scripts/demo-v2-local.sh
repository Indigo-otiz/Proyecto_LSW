#!/bin/bash
# Solo fixtures locales desechables. No lee .env ni utiliza bases existentes.
set -e
cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1
N=sixseven-demo-v2
TOKEN="sixseven-demo-$$"
for name in "$N-pg" "$N-mongo" "$N-rest"; do
  if docker container inspect "$name" >/dev/null 2>&1; then echo "Recurso existente: $name; no se toca"; exit 2; fi
done
if docker network inspect "$N" >/dev/null 2>&1; then echo "Red existente: $N; no se toca"; exit 2; fi
cleanup() {
  for name in "$N-rest" "$N-mongo" "$N-pg"; do
    if [ "$(docker inspect --format '{{index .Config.Labels "sixseven.demo.run"}}' "$name" 2>/dev/null)" = "$TOKEN" ]; then docker rm -f "$name" >/dev/null; fi
  done
  if [ "$(docker network inspect --format '{{index .Labels "sixseven.demo.run"}}' "$N" 2>/dev/null)" = "$TOKEN" ]; then docker network rm "$N" >/dev/null; fi
}
trap cleanup EXIT
docker network create --label "sixseven.demo.run=$TOKEN" "$N" >/dev/null
docker run -d --name "$N-pg" --label "sixseven.demo.run=$TOKEN" --network "$N" --tmpfs /var/lib/postgresql/data -e POSTGRES_PASSWORD=synthetic-local-only -e POSTGRES_DB=ci_demo_market postgres:15.14 >/dev/null
docker run -d --name "$N-mongo" --label "sixseven.demo.run=$TOKEN" --tmpfs /data/db -p 127.0.0.1::27017 mongo:7.0.24 --setParameter enableTestCommands=1 >/dev/null
ready=false
for i in $(seq 30); do if docker exec "$N-pg" pg_isready -U postgres -d ci_demo_market >/dev/null 2>&1; then ready=true; break; fi; sleep 1; done
if [ "$ready" != true ]; then echo 'PostgreSQL no disponible'; exit 2; fi
for file in tests/f2a/fixtures/market-providers-reference.sql tests/f2a/fixtures/catalogs-reference.sql tests/f2a/fixtures/catalogs-sample.sql; do
  docker exec -i "$N-pg" psql -U postgres -d ci_demo_market -v ON_ERROR_STOP=1 < "$file" >/dev/null
done
docker run -d --name "$N-rest" --label "sixseven.demo.run=$TOKEN" --network "$N" -p 127.0.0.1::3000 -e "PGRST_DB_URI=postgres://postgres:synthetic-local-only@$N-pg:5432/ci_demo_market" -e PGRST_DB_ANON_ROLE=market_test_writer -e PGRST_JWT_SECRET=synthetic-frenteb-local-test-secret-only postgrest/postgrest:v12.2.3 >/dev/null
export DCC_MARKET_TEST_REST_URL="http://$(docker port "$N-rest" 3000/tcp)"
export CATALOG_TEST_REST_URL="$DCC_MARKET_TEST_REST_URL"
export DCC_MARKET_TEST_MONGO_URI="mongodb://$(docker port "$N-mongo" 27017/tcp)"
ready=false
for i in $(seq 30); do if curl -fsS "$DCC_MARKET_TEST_REST_URL/" >/dev/null 2>&1 && docker exec "$N-mongo" mongosh --quiet --eval 'db.runCommand({ping:1})' >/dev/null 2>&1; then ready=true; break; fi; sleep 1; done
if [ "$ready" != true ]; then echo 'PostgREST/MongoDB no disponibles'; exit 2; fi
node scripts/demo-v2.mjs
