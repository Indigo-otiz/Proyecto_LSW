#!/bin/bash
# Pruebas del instalador de bases de datos contra PostgreSQL, PostgREST y MongoDB EFIMEROS (Docker local, 127.0.0.1, datos sinteticos).
# No usa credenciales ni servicios remotos y no carga archivos .env. Solo crea y elimina los contenedores y la red «sixseven-inst*».
# Uso: bash tests/database/run-local.sh      (KEEP=1 conserva los contenedores para inspeccion)
set -e
cd "$(dirname "$0")/../.."
N=${INSTALLER_TEST_PREFIX:-sixseven-inst}; PGP=${INSTALLER_PG_PORT:-55452}; MP=${INSTALLER_MONGO_PORT:-57037}; RP=${INSTALLER_REST_PORT:-53020}
[[ "$N" =~ ^sixseven-[a-z0-9-]+$ ]] || exit 2
for port in "$PGP" "$MP" "$RP"; do [[ "$port" =~ ^[0-9]+$ ]] && [ "$port" -ge 1024 ] && [ "$port" -le 65535 ] || exit 2; done
PG_IMAGE=${INSTALLER_PG_IMAGE:-postgres:17}; MONGO_IMAGE=${INSTALLER_MONGO_IMAGE:-mongo:8.0.17}; REST_IMAGE=${INSTALLER_REST_IMAGE:-postgrest/postgrest:v12.2.3}
PGNM=${INSTALLER_PG_NOMARK_PORT:-55453}; MNM=${INSTALLER_MONGO_NOMARK_PORT:-57038}
cleanup() { docker rm -f $N-pg $N-mongo $N-rest $N-pg-nomark $N-mongo-nomark >/dev/null 2>&1 || true; docker network rm $N >/dev/null 2>&1 || true; }
for name in $N-pg $N-mongo $N-rest $N-pg-nomark $N-mongo-nomark; do
  if docker container inspect "$name" >/dev/null 2>&1; then echo "Recurso existente: $name; no se toca"; exit 2; fi
done
if docker network inspect "$N" >/dev/null 2>&1; then echo "Red existente: $N; no se toca"; exit 2; fi
[ -z "$KEEP" ] && trap cleanup EXIT
docker network create $N >/dev/null
docker run -d --name $N-pg --network $N -e POSTGRES_PASSWORD=test -p 127.0.0.1:$PGP:5432 $PG_IMAGE >/dev/null
docker run -d --name $N-mongo -e MONGO_INITDB_ROOT_USERNAME=root -e MONGO_INITDB_ROOT_PASSWORD=rootpw -p 127.0.0.1:$MP:27017 $MONGO_IMAGE >/dev/null
# Segundo par SIN el marcador del sandbox: un destino local que no es el sandbox debe rechazar toda escritura.
docker run -d --name $N-pg-nomark -e POSTGRES_PASSWORD=test -p 127.0.0.1:$PGNM:5432 $PG_IMAGE >/dev/null
docker run -d --name $N-mongo-nomark -p 127.0.0.1:$MNM:27017 $MONGO_IMAGE >/dev/null
for i in $(seq 60); do docker exec $N-pg pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break; sleep 1; done
for i in $(seq 60); do docker exec $N-pg-nomark pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break; sleep 1; done
sleep 4
for i in $(seq 60); do docker exec $N-mongo mongosh --quiet -u root -p rootpw --authenticationDatabase admin --eval 'db.runCommand({ping:1})' >/dev/null 2>&1 && break; sleep 1; done
# Marcadores del sandbox y roles que en Supabase administra el servicio (aqui sinteticos).
docker exec $N-pg psql -U postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE sixseven_local_sandbox" -c "CREATE DATABASE inst_rest" >/dev/null
docker exec -i $N-pg psql -U postgres -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE authenticator LOGIN NOINHERIT PASSWORD 'authpw'; GRANT anon, authenticated, service_role TO authenticator;
SQL
docker exec $N-mongo mongosh --quiet -u root -p rootpw --authenticationDatabase admin --eval 'db.getSiblingDB("sixseven_local_sandbox").createCollection("marker")' >/dev/null
# Privilegios por defecto que Supabase concede en public: el instalador debe revocarlos. Base «inst_rest» para PostgREST.
docker exec -i $N-pg psql -U postgres -d inst_rest -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
SQL
export INSTALLER_PG_ADMIN_URL="postgres://postgres:test@127.0.0.1:$PGP/postgres"
export INSTALLER_MONGO_ADMIN_URI="mongodb://root:rootpw@127.0.0.1:$MP/?authSource=admin&directConnection=true"
export INSTALLER_PG_NOMARK_URL="postgres://postgres:test@127.0.0.1:$PGNM/postgres"
export INSTALLER_MONGO_NOMARK_URI="mongodb://127.0.0.1:$MNM/?directConnection=true"
export INSTALLER_REST_URL="http://127.0.0.1:$RP"
export INSTALLER_JWT_SECRET="$(printf 'x%.0s' $(seq 40))"
export INSTALLER_REST_DB_URL="postgres://postgres:test@127.0.0.1:$PGP/inst_rest"
# El propio instalador (en prueba) prepara la base de PostgREST.
export SIXSEVEN_INSTALL_PG_URL="$INSTALLER_REST_DB_URL"
FP=$(node scripts/database/cli.mjs plan --store postgres --url-env SIXSEVEN_INSTALL_PG_URL --json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).plan.fingerprint))")
node scripts/database/cli.mjs install --store postgres --url-env SIXSEVEN_INSTALL_PG_URL --write --confirm-target "$FP" >/dev/null
docker run -d --name $N-rest --network $N -p 127.0.0.1:$RP:3000 -e PGRST_DB_URI="postgres://authenticator:authpw@$N-pg:5432/inst_rest" -e PGRST_DB_SCHEMAS=public \
  -e PGRST_DB_ANON_ROLE=anon -e PGRST_JWT_SECRET="$INSTALLER_JWT_SECRET" $REST_IMAGE >/dev/null
for i in $(seq 30); do curl -s -o /dev/null "http://127.0.0.1:$RP/" && break; sleep 1; done
RC=0
npx vitest run tests/database/ --reporter=default "$@" || RC=$?
echo "== ensayo de autonomia: instalador extraido sin Git, OpenSpec ni historicos =="
node tests/database/extracted-check.mjs || RC=$?
exit $RC
