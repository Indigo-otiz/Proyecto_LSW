#!/bin/bash
# Autoprueba de scripts/demo-integral-local.sh (W-1/W-2/limpieza). Solo loopback y Docker local; no toca recursos ajenos
# (si «sixseven-demoapp-mongo» ya existe, se detiene). Uso: bash scripts/demo-integral-local.selftest.sh
cd "$(dirname "$0")/.."
FAIL=0; ok() { echo "PASS  $1"; }; bad() { echo "FAIL  $1"; FAIL=1; }
T="${TEMP:-/tmp}"
if docker container inspect sixseven-demoapp-mongo >/dev/null 2>&1; then echo "Recurso existente: sixseven-demoapp-mongo; no se toca"; exit 2; fi
alive() { node -e "const s=require('net').connect({port:$1,host:'127.0.0.1'});s.on('connect',()=>{s.destroy();process.exit(0)});s.on('error',()=>process.exit(1))"; }

# T1: puerto ocupado → aborta con código 3 antes de crear nada y el ocupante sigue intacto (W-1)
for port in 3000 5180 57057; do
  node -e "require('net').createServer(c=>{c.on('error',()=>{});c.end('FOREIGN')}).listen($port,'127.0.0.1')" & LP=$!
  sleep 1
  OUT=$(bash scripts/demo-integral-local.sh 2>&1); CODE=$?
  [ "$CODE" = "3" ] && echo "$OUT" | grep -q "Ocupado\|ocupado" && ok "puerto $port ocupado: aborta (exit 3)" || bad "puerto $port ocupado: exit=$CODE"
  echo "$OUT" | grep -q "API http" && bad "puerto $port: anunció éxito"
  docker container inspect sixseven-demoapp-mongo >/dev/null 2>&1 && bad "puerto $port: creó contenedor" || ok "puerto $port: sin contenedor creado"
  alive $port && ok "puerto $port: el ocupante sigue intacto" || bad "puerto $port: ocupante afectado"
  kill $LP 2>/dev/null; sleep 1
done

# T2: contenedor ajeno con el mismo nombre → exit 2 y sigue existiendo (no se borra lo ajeno)
docker create --name sixseven-demoapp-mongo mongo:7.0.24 >/dev/null
bash scripts/demo-integral-local.sh >/dev/null 2>&1; CODE=$?
[ "$CODE" = "2" ] && ok "contenedor ajeno: exit 2" || bad "contenedor ajeno: exit=$CODE"
docker container inspect sixseven-demoapp-mongo >/dev/null 2>&1 && ok "contenedor ajeno intacto" || bad "contenedor ajeno borrado"
docker rm -f sixseven-demoapp-mongo >/dev/null 2>&1

# T3: arranque real, login MongoDB OK, login PostgreSQL por error NO resuelve DNS (guard), limpieza al terminar (W-2)
LOG="$T/demo_selftest.log"; : > "$LOG"
bash scripts/demo-integral-local.sh > "$LOG" 2>&1 & SP=$!
for i in $(seq 120); do grep -q "API http" "$LOG" && break; sleep 1; done
grep -q "API http" "$LOG" && ok "arranque: banner tras /health de la API propia" || bad "arranque: sin banner"
body() { printf '{"email":"demo.profesor@example.test","password":"Demo-Local-2026!","chosenDatastore":"%s","chosenBroker":"ALPACA"}' "$1"; }
MONGO=$(curl -s -m 10 -X POST -H 'Content-Type: application/json' -d "$(body MONGODB)" http://127.0.0.1:3000/api/v2/auth/login)
echo "$MONGO" | grep -q '"success":true' && ok "login MongoDB exitoso" || bad "login MongoDB: $MONGO"
PG=$(curl -s -m 15 -X POST -H 'Content-Type: application/json' -d "$(body POSTGRES_SUPABASE)" http://127.0.0.1:3000/api/v2/auth/login)
echo "$PG" | grep -q '"success":true' && bad "login PostgreSQL por error: aceptado" || ok "login PostgreSQL por error: rechazado ($PG)"
grep -q 'BLOCKED_EXTERNAL_HOST' "$LOG" && grep -q 'marcador-local-no-contactado.supabase.co' "$LOG" && ok "guard: el host externo se bloqueó ANTES de la resolución DNS" || bad "guard: sin registro de bloqueo"
kill $SP 2>/dev/null; sleep 6
docker container inspect sixseven-demoapp-mongo >/dev/null 2>&1 && bad "limpieza: queda contenedor" || ok "limpieza: contenedor eliminado"
for port in 3000 5180 57057; do alive $port && bad "limpieza: puerto $port sigue abierto" || ok "limpieza: puerto $port libre"; done
# T4: guard de red, casos adversariales (127.evil.*, IP no loopback, net.connect, http.get, dns.resolve*, Resolver, DEMO_ALLOW_EXTERNAL)
GOUT=$(node scripts/demo-integral-guard.selftest.cjs 2>&1)
echo "$GOUT" | grep -E "^FAIL" | sed 's/^/      /'
echo "$GOUT" | grep -q "GUARD AUTOPRUEBA OK" && ok "guard: $(echo "$GOUT" | grep -c '^PASS') comprobaciones adversariales" || bad "guard: autoprueba adversarial con fallos"

# T5: rutas de aborto exit 4 (API muere, API sin /health, UI sin responder): sin banner y con limpieza. Se ejecuta una COPIA
# del script con el comando de la API/UI sustituido por uno defectuoso (la copia vive en scripts/ para resolver la raíz).
COPY="scripts/_selftest_copy.sh"
fault() { # $1 etiqueta, $2 sustitución sed, $3 variables de entorno
  sed "$2" scripts/demo-integral-local.sh > "$COPY"
  T0=$SECONDS; OUT=$(env $3 bash "$COPY" 2>&1); CODE=$?; DT=$((SECONDS-T0))
  [ "$CODE" = "4" ] && ok "$1: exit 4" || bad "$1: exit=$CODE"
  [ -z "$4" ] || { [ "$DT" -lt "$4" ] && ok "$1: aborta por muerte del proceso en ${DT}s (< $4 s), no por tiempo de espera" || bad "$1: tardó ${DT}s (>= $4 s): no vigila la muerte del proceso"; }
  echo "$OUT" | grep -q "API http" && bad "$1: banner prematuro" || ok "$1: sin banner"
  docker container inspect sixseven-demoapp-mongo >/dev/null 2>&1 && bad "$1: queda contenedor" || ok "$1: contenedor eliminado"
  for port in 3000 5180 57057; do alive $port && bad "$1: puerto $port abierto" || true; done
  rm -f "$COPY"; sleep 1
}
fault "API muere al arrancar" 's#node projects/rest-api/options_api/dist/index.js#node -e "setTimeout(()=>process.exit(1),500)"#' "DEMO_API_WAIT=60" 45
fault "API viva sin /health" 's#node projects/rest-api/options_api/dist/index.js#node -e "setInterval(()=>{},1000)"#' "DEMO_API_WAIT=4"
fault "UI viva sin responder" 's#npx vite --port $UI --strictPort#node -e "setInterval(()=>{},1000)"#' "DEMO_UI_WAIT=4"

[ "$FAIL" = "0" ] && echo "AUTOPRUEBA OK" || echo "AUTOPRUEBA CON FALLOS"
exit $FAIL
