#!/bin/bash
# Scripts directos (database/direct) contra PostgreSQL y MongoDB EFIMEROS (Docker local, 127.0.0.1, datos sinteticos): controles negativos y
# equivalencia con el instalador automatizado. No usa credenciales ni servicios remotos. Solo crea y elimina los contenedores «sixseven-direct-*».
# Uso: bash tests/database/run-direct-local.sh      (KEEP=1 conserva los contenedores)
set -e
cd "$(dirname "$0")/../.."
export MSYS_NO_PATHCONV=1
N=${DIRECT_TEST_PREFIX:-sixseven-direct}; PGP=${DIRECT_PG_PORT:-55462}; MP=${DIRECT_MONGO_PORT:-57047}
[[ "$N" =~ ^sixseven-[a-z0-9-]+$ ]] || exit 2
PG_IMAGE=${INSTALLER_PG_IMAGE:-postgres:17}; MONGO_IMAGE=${INSTALLER_MONGO_IMAGE:-mongo:8.0.17}
cleanup() { docker rm -f $N-pg $N-mongo >/dev/null 2>&1 || true; }
for name in $N-pg $N-mongo; do if docker container inspect "$name" >/dev/null 2>&1; then echo "Recurso existente: $name; no se toca"; exit 2; fi; done
[ -z "$KEEP" ] && trap cleanup EXIT
TMP=$(mktemp -d); TMPD=$(cygpath -m "$TMP" 2>/dev/null || echo "$TMP"); [ -z "$KEEP" ] && trap 'cleanup; rm -rf "$TMP"' EXIT
docker run -d --name $N-pg -e POSTGRES_PASSWORD=pgtest -p 127.0.0.1:$PGP:5432 $PG_IMAGE >/dev/null
docker run -d --name $N-mongo -e MONGO_INITDB_ROOT_USERNAME=root -e MONGO_INITDB_ROOT_PASSWORD=mgtest -p 127.0.0.1:$MP:27017 $MONGO_IMAGE >/dev/null
for i in $(seq 60); do docker exec $N-pg pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break; sleep 1; done
sleep 4
for i in $(seq 60); do docker exec $N-mongo mongosh --quiet -u root -p mgtest --authenticationDatabase admin --eval 'db.runCommand({ping:1})' >/dev/null 2>&1 && break; sleep 1; done
PSQL="docker exec -i $N-pg psql -U postgres -v ON_ERROR_STOP=1"
M="docker exec $N-mongo mongosh --quiet -u root -p mgtest --authenticationDatabase admin"
FAIL=0; ok() { echo "PASS $1"; }; bad() { echo "FAIL $1"; FAIL=1; }

# Roles que en Supabase administra el servicio (aqui sinteticos) y bases nuevas: una para el script, otra para el instalador, otra con un objeto ajeno.
$PSQL -c "CREATE DATABASE sixseven_local_sandbox" -c "CREATE DATABASE inst_dscript" -c "CREATE DATABASE inst_dinstaller" -c "CREATE DATABASE inst_dforeign" -c "CREATE DATABASE inst_dunconfirmed" >/dev/null
$PSQL -c "CREATE ROLE anon NOLOGIN" -c "CREATE ROLE authenticated NOLOGIN" -c "CREATE ROLE service_role NOLOGIN BYPASSRLS" -c "CREATE ROLE sixseven_app LOGIN PASSWORD 'apppw' BYPASSRLS" -c "GRANT service_role TO sixseven_app" >/dev/null
for d in inst_dscript inst_dinstaller inst_dforeign inst_dunconfirmed; do $PSQL -d $d -c "GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;" >/dev/null; done
$M --eval 'db.getSiblingDB("sixseven_local_sandbox").createCollection("marker")' >/dev/null

export DIRECT_REF_PG="postgres://postgres:pgtest@127.0.0.1:$PGP/inst_dinstaller" DIRECT_REF_MG="mongodb://root:mgtest@127.0.0.1:$MP/?authSource=admin&directConnection=true"
count_tables() { $PSQL -d "$1" -Atc "SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'" ; }

# --- Controles negativos PostgreSQL (no deben escribir nada) ---
if $PSQL -d inst_dunconfirmed < database/direct/sixseven-postgres.sql >/dev/null 2>&1; then bad "PG: sin editar la confirmacion se debe rechazar"; else [ "$(count_tables inst_dunconfirmed)" = 0 ] && ok "PG: confirmacion sin editar rechazada sin escribir" || bad "PG: escribio pese a la confirmacion"; fi
$PSQL -d inst_dforeign -c "CREATE TABLE public.ajena (x int)" >/dev/null
if sed "s/EN_<BASE>/EN_inst_dforeign/" database/direct/sixseven-postgres.sql | $PSQL -d inst_dforeign >/dev/null 2>&1; then bad "PG: destino con objeto ajeno debe rechazarse"; else [ "$(count_tables inst_dforeign)" = 1 ] && [ "$($PSQL -d inst_dforeign -Atc "SELECT count(*) FROM pg_namespace WHERE nspname='sixseven_installation'")" = 0 ] && ok "PG: destino con objeto ajeno rechazado sin modificarlo" || bad "PG: modifico un destino ajeno"; fi
if sed "s/EN_<BASE>/EN_otra_base/" database/direct/sixseven-postgres.sql | $PSQL -d inst_dunconfirmed >/dev/null 2>&1; then bad "PG: confirmacion de otra base debe rechazarse"; else [ "$(count_tables inst_dunconfirmed)" = 0 ] && ok "PG: confirmacion de otra base rechazada sin escribir" || bad "PG: escribio con confirmacion ajena"; fi
# Fallo inducido en la comprobacion previa a COMPLETE: se revierte toda la transaccion.
if sed "s/EN_<BASE>/EN_inst_dunconfirmed/; s/'QUOTE'/'QUOTEX'/" database/direct/sixseven-postgres.sql | $PSQL -d inst_dunconfirmed >/dev/null 2>&1; then bad "PG: fallo inducido no detectado"; else [ "$(count_tables inst_dunconfirmed)" = 0 ] && ok "PG: fallo inducido revertido por completo" || bad "PG: dejo objetos tras un fallo"; fi

# --- Instalacion con el script, y segunda ejecucion ---
sed "s/EN_<BASE>/EN_inst_dscript/" database/direct/sixseven-postgres.sql | $PSQL -d inst_dscript >/dev/null && ok "PG: script instalado (COMPLETE)" || bad "PG: el script fallo"
if sed "s/EN_<BASE>/EN_inst_dscript/" database/direct/sixseven-postgres.sql | $PSQL -d inst_dscript >/dev/null 2>&1; then bad "PG: segunda ejecucion debe rechazarse"; else ok "PG: segunda ejecucion rechazada"; fi

# --- Instalador automatizado sobre la base de referencia ---
node scripts/database/cli.mjs install --store postgres --url-env DIRECT_REF_PG --write --confirm-target "$(node scripts/database/cli.mjs plan --store postgres --url-env DIRECT_REF_PG | awk '/huella/ {print $NF}')" >/dev/null && ok "PG: instalador automatizado sobre la base de referencia" || bad "PG: el instalador fallo"

# --- MongoDB ---
edit_mongo() { sed "s/^const DATABASE_NAME = .*/const DATABASE_NAME = '$1';/; s/^const CONFIRMACION = .*/const CONFIRMACION = 'CONFIRMO_INSTALAR_SIXSEVEN_1.0.0_EN_$1';/" database/direct/sixseven-mongodb.js > "$TMP/$1.js"; docker cp "$TMPD/$1.js" $N-mongo:/tmp/$1.js; }
docker cp database/direct/sixseven-mongodb.js $N-mongo:/tmp/raw.js
if $M --file /tmp/raw.js >/dev/null 2>&1; then bad "MG: sin editar se debe rechazar"; else ok "MG: script sin editar rechazado"; fi
$M --eval 'db.getSiblingDB("inst_mforeign").ajena.insertOne({a:1})' >/dev/null; edit_mongo inst_mforeign
if $M --file /tmp/inst_mforeign.js >/dev/null 2>&1; then bad "MG: destino con coleccion ajena debe rechazarse"; else [ "$($M --quiet --eval 'print(db.getSiblingDB("inst_mforeign").getCollectionNames().join(","))')" = "ajena" ] && ok "MG: destino con coleccion ajena rechazado sin modificarlo" || bad "MG: modifico un destino ajeno"; fi
edit_mongo inst_mscript
$M --file /tmp/inst_mscript.js >/dev/null && ok "MG: script instalado (COMPLETE)" || bad "MG: el script fallo"
if $M --file /tmp/inst_mscript.js >/dev/null 2>&1; then bad "MG: segunda ejecucion debe rechazarse"; else ok "MG: segunda ejecucion rechazada"; fi
$M --eval 'db.getSiblingDB("inst_mscript").createUser({user:"sixseven_app",pwd:"apppw",roles:[{role:"readWrite",db:"inst_mscript"}]})' >/dev/null
MG_REF="mongodb://root:mgtest@127.0.0.1:$MP/?authSource=admin&directConnection=true"; export DIRECT_REF_MG="$MG_REF"
node scripts/database/cli.mjs install --store mongo --uri-env DIRECT_REF_MG --database inst_minstaller --write --confirm-target "$(node scripts/database/cli.mjs plan --store mongo --uri-env DIRECT_REF_MG --database inst_minstaller | awk '/huella/ {print $NF}')" >/dev/null && ok "MG: instalador automatizado sobre la base de referencia" || bad "MG: el instalador fallo"
# Interrupcion: queda parcial y el instalador la completa con resume.
sed "s/^const DATABASE_NAME = .*/const DATABASE_NAME = 'inst_mpartial';/; s/^const CONFIRMACION = .*/const CONFIRMACION = 'CONFIRMO_INSTALAR_SIXSEVEN_1.0.0_EN_inst_mpartial';/; s/    done('seed:providers');/    throw new Error('interrupcion simulada');/" database/direct/sixseven-mongodb.js > "$TMP/p.js"; docker cp "$TMPD/p.js" $N-mongo:/tmp/p.js
$M --file /tmp/p.js >/dev/null 2>&1 && bad "MG: interrupcion simulada no ocurrio" || {
  A="--store mongo --uri-env DIRECT_REF_MG --database inst_mpartial"
  node scripts/database/cli.mjs status $A | grep -q "estado: PARTIAL" && ok "MG: la interrupcion deja una instalacion PARCIAL reconocida" || bad "MG: estado tras interrupcion"
  node scripts/database/cli.mjs resume $A --write --confirm-target "$(node scripts/database/cli.mjs plan $A | awk '/huella/ {print $NF}')" >/dev/null && node scripts/database/cli.mjs status $A | grep -q "estado: COMPLETE" && ok "MG: db:resume completa la instalacion interrumpida" || bad "MG: resume"; }

# --- Muerte del proceso (quit sin finally) en cada ventana: el instalador conserva sus guardas y nada se declara COMPLETE ---
kill_at() { # $1 base, $2 patron a sustituir, $3 sustitucion
  sed "s/^const DATABASE_NAME = .*/const DATABASE_NAME = '$1';/; s/^const CONFIRMACION = .*/const CONFIRMACION = 'CONFIRMO_INSTALAR_SIXSEVEN_1.0.0_EN_$1';/; s/$2/$3/" database/direct/sixseven-mongodb.js > "$TMP/$1.js"; docker cp "$TMPD/$1.js" $N-mongo:/tmp/$1.js
  $M --file /tmp/$1.js >/dev/null 2>&1 && return 1 || return 0; }
# (a) tras crear el registro y antes del bloqueo: sin version ni bloqueo; el script lo rechaza y el instalador (EMPTY) instala sin problema.
kill_at inst_mkilla "  regCol().insertOne({ _id: reg.lockId" "  quit(3); regCol().insertOne({ _id: reg.lockId" && ok "MG: muerte tras crear el registro" || bad "MG: no murio (a)"
A="--store mongo --uri-env DIRECT_REF_MG --database inst_mkilla"
node scripts/database/cli.mjs status $A | grep -q "estado: EMPTY" && ok "MG(a): el instalador ve el destino como EMPTY" || bad "MG(a): estado"
if $M --file /tmp/inst_mkilla.js >/dev/null 2>&1; then bad "MG(a): el script no debe reejecutarse"; else ok "MG(a): el script rechaza reejecutar sobre un registro vacio"; fi
node scripts/database/cli.mjs install $A --write --confirm-target "$(node scripts/database/cli.mjs plan $A | awk '/huella/ {print $NF}')" >/dev/null && node scripts/database/cli.mjs status $A | grep -q "estado: COMPLETE" && ok "MG(a): el instalador completa el destino" || bad "MG(a): install"
# (b) tras el bloqueo y antes de la version: el bloqueo queda y el instalador lo rechaza (guarda de C2) sin escribir colecciones.
kill_at inst_mkillb "    regCol().insertOne({ _id: P.version" "    quit(3); regCol().insertOne({ _id: P.version" && ok "MG: muerte tras el bloqueo" || bad "MG: no murio (b)"
A="--store mongo --uri-env DIRECT_REF_MG --database inst_mkillb"
if node scripts/database/cli.mjs install $A --write --confirm-target "$(node scripts/database/cli.mjs plan $A | awk '/huella/ {print $NF}')" 2>&1 | grep -q "LOCKED"; then ok "MG(b): el instalador rechaza el bloqueo ajeno (LOCKED) sin escribir"; else bad "MG(b): guarda de bloqueo"; fi
[ "$($M --quiet --eval 'print(db.getSiblingDB("inst_mkillb").getCollectionNames().join(","))')" = "sixseven_schema_migrations" ] && ok "MG(b): solo existe el registro; ninguna coleccion de aplicacion" || bad "MG(b): colecciones inesperadas"
# (c) durante los pasos: PARCIAL con bloqueo reciente; resume se rechaza (LOCK_ACTIVE) porque el script renovo su actividad en cada paso.
kill_at inst_mkillc "    done('seed:providers');" "    done('seed:providers'); quit(3);" && ok "MG: muerte durante los pasos" || bad "MG: no murio (c)"
A="--store mongo --uri-env DIRECT_REF_MG --database inst_mkillc"
node scripts/database/cli.mjs status $A | grep -q "estado: PARTIAL" && ok "MG(c): instalacion PARCIAL reconocida" || bad "MG(c): estado"
RUN=$($M --quiet --eval 'print(db.getSiblingDB("inst_mkillc").sixseven_schema_migrations.findOne({_id:"installation-lock"}).runId)')
if node scripts/database/cli.mjs resume $A --write --confirm-target "$(node scripts/database/cli.mjs plan $A | awk '/huella/ {print $NF}')" --release-stale-lock "$RUN" 2>&1 | grep -q "LOCK_ACTIVE"; then ok "MG(c): con actividad reciente el instalador NO libera el bloqueo (LOCK_ACTIVE)"; else bad "MG(c): guarda LOCK_ACTIVE"; fi
if [ -n "$KILL_WAIT" ]; then sleep 65; node scripts/database/cli.mjs resume $A --write --confirm-target "$(node scripts/database/cli.mjs plan $A | awk '/huella/ {print $NF}')" --release-stale-lock "$RUN" >/dev/null && node scripts/database/cli.mjs status $A | grep -q "estado: COMPLETE" && ok "MG(c): tras 60 s sin actividad, resume --release-stale-lock completa" || bad "MG(c): recuperacion"; fi

# --- Equivalencia con el instalador y comprobacion con db:verify/status/install ---
export DIRECT_PG_ADMIN_BASE="postgres://postgres:pgtest@127.0.0.1:$PGP" DIRECT_PG_APP_BASE="postgres://sixseven_app:apppw@127.0.0.1:$PGP"
export DIRECT_MONGO_ADMIN_BASE="mongodb://root:mgtest@127.0.0.1:$MP" DIRECT_MONGO_APP_BASE="mongodb://sixseven_app:apppw@127.0.0.1:$MP/<db>?authSource=<db>&directConnection=true"
export DIRECT_PG_SCRIPT=inst_dscript DIRECT_PG_INSTALLER=inst_dinstaller DIRECT_MONGO_SCRIPT=inst_mscript DIRECT_MONGO_INSTALLER=inst_minstaller
node tests/database/direct-equivalence.mjs || FAIL=1
[ "$FAIL" = 0 ] && echo "RESULTADO: PASS" || echo "RESULTADO: FAIL"
exit $FAIL
