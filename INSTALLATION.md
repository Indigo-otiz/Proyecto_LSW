# Guía de instalación

Esta guía instala SIXSEVEN desde cero, con usuarios y datos guardados en **PostgreSQL** (Supabase) y **MongoDB** (Atlas). No requiere conocer el proyecto. Siga los pasos en orden. Para saber qué hace la aplicación, vea el [README](README.md).

1. [Requisitos previos](#1-requisitos-previos)
2. [Clonar e instalar dependencias](#2-clonar-el-repositorio-e-instalar-dependencias)
3. [Preparar Supabase y MongoDB Atlas](#3-preparar-supabase-y-mongodb-atlas)
4. [Instalar las estructuras de las bases](#4-instalar-las-estructuras-de-las-bases)
5. [Configurar el archivo .env](#5-configurar-el-archivo-env)
6. [Ejecutar la aplicación](#6-ejecutar-la-aplicación)
7. [Verificar el funcionamiento](#7-verificar-el-funcionamiento)
8. [Primer acceso y uso básico](#8-primer-acceso-y-uso-básico)
9. [Proveedores, Gemini y brokers](#9-configuración-opcional-proveedores-gemini-y-brokers-paper)

También: [errores frecuentes](#errores-frecuentes), [recuperación](#recuperación), [prueba local con contenedores](#anexo-prueba-local-con-contenedores) y [videos y recursos](#recursos-complementarios).

Usted usa sus propias cuentas, nombres, contraseñas y claves. En los ejemplos, `mi_base` es el nombre de la base de MongoDB, `usuario_instalador` la cuenta que crea las estructuras y `usuario_app` la cuenta que usa la aplicación; sustitúyalos por los suyos.

## 1. Requisitos previos

- **Node.js 24** (`>=24 <25`), que incluye **npm 11** (`>=11 <12`): descárguelo de [nodejs.org](https://nodejs.org/).
- **Git:** descárguelo de [git-scm.com](https://git-scm.com/downloads).
- Un **proyecto de Supabase** y un **clúster de MongoDB Atlas** (los gratuitos son suficientes), con una base nueva en cada uno.
- Solo para el camino B del paso 4: `psql` o el editor SQL de Supabase, y [`mongosh`](https://www.mongodb.com/docs/mongodb-shell/install/).
- Docker únicamente si quiere probar en local sin servicios en la nube.

**Dónde se escriben los comandos:** en una terminal. En Windows abra **PowerShell** desde el menú Inicio; en Linux, **Terminal**. Pegue cada comando y pulse Enter. Después de instalar Node.js y Git, abra una terminal nueva y ejecute `node --version`, `npm --version` y `git --version`: deben mostrar `v24…`, `11…` y una versión de Git.

**Compatibilidad:** la instalación y `npm run dev` se han comprobado en Windows y Linux; macOS no está verificado.

## 2. Clonar el repositorio e instalar dependencias

```bash
git clone https://github.com/UltraFIC/fic-lsw-ago-dic-26-inv-e7.git proyecto
cd proyecto
npm ci
```

El paso está completo cuando `npm ci` termina con un resumen `added … packages` y sin líneas `npm error`. Ejecute los comandos de esta guía desde la carpeta `proyecto`; si abre otra terminal, entre primero en ella con `cd`.

## 3. Preparar Supabase y MongoDB Atlas

Los nombres de los menús de los paneles pueden cambiar. Documentación oficial: [Supabase](https://supabase.com/docs/guides/database/connecting-to-postgres) (conexión, [SSL](https://supabase.com/docs/guides/platform/ssl-enforcement) y [claves de API](https://supabase.com/docs/guides/getting-started/api-keys)) y [MongoDB Atlas](https://www.mongodb.com/docs/atlas/) ([acceso IP](https://www.mongodb.com/docs/atlas/security/ip-access-list/), [conexión](https://www.mongodb.com/docs/atlas/driver-connection/) y [usuarios](https://www.mongodb.com/docs/atlas/security-add-mongodb-users/)).

### Dos clases de cuenta

| Cuenta | Para qué | Dónde se guarda | Permisos |
|---|---|---|---|
| **Administrativa** (`usuario_instalador`) | Crear las estructuras (paso 4) | Solo en variables de su terminal | PostgreSQL: puede crear esquemas y tablas. MongoDB: `dbAdmin` y `readWrite` solo sobre su base |
| **De ejecución** (`usuario_app`) | La aplicación en marcha | `projects/rest-api/options_api/.env` | PostgreSQL: `LOGIN`, `BYPASSRLS` y miembro de `service_role`. MongoDB: `readWrite` solo sobre su base |

Guarde las contraseñas en un gestor de contraseñas y no las escriba en archivos versionados, chats ni capturas. No nombre las variables de las cuentas administrativas con los prefijos `SIXSEVEN_`, `SUPABASE_`, `MONGODB_`, `ALPACA_`, `IBKR_`, `WEBULL_` o `INTEGRATION_`: la aplicación rechaza al arrancar las variables que no reconoce con esos prefijos.

### Contraseñas y claves aleatorias

Este comando genera una cadena aleatoria que solo tiene letras y números. Úselo, una vez por cada valor, para las contraseñas de las cuentas y para las claves del paso 5:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

### Supabase (PostgreSQL)

1. Cree un **proyecto nuevo** y guarde la contraseña de la base.
2. Anote tres datos del panel: la **cadena de conexión** (*Connect*), la **URL del proyecto** (`https://<ref>.supabase.co`) y la **clave de servicio** (*Project Settings* → *API Keys*: una clave `sb_secret_…` o la clave `service_role`). La clave de servicio es secreta; la clave pública (`anon` o *publishable*) no sirve.
3. **Conexión:** la cadena directa usa IPv6. En una red solo IPv4 use el complemento IPv4 de Supabase o el *pooler* en **modo sesión** (puerto 5432; esta opción no está verificada; en la cadena del *pooler* el usuario se escribe `usuario.<ref>`). No use el *pooler* en modo transacción (puerto 6543).
4. **Certificado:** las conexiones remotas exigen `sslmode=verify-full`. Descargue el certificado raíz en *Project Settings* → *Database* → *SSL Configuration* y, en **cada terminal** donde ejecute el instalador o la aplicación, indique su ruta:

   PowerShell:

   ```powershell
   $env:NODE_EXTRA_CA_CERTS = 'C:\ruta\a\certificado.crt'
   ```

   Linux:

   ```bash
   export NODE_EXTRA_CA_CERTS=/ruta/a/certificado.crt
   ```

   `psql` no lee esa variable: añada `sslrootcert=/ruta/a/certificado.crt` a la cadena o use `PGSSLROOTCERT`. No rebaje la verificación a `require` o `disable`: el instalador lo rechaza.
5. **Cuentas.** Las órdenes SQL se ejecutan en el panel de Supabase: *SQL Editor* → *New query*, pegue el texto, sustituya `<clave-generada>` y pulse *Run*; debe responder sin errores. Como administrativa puede usar el rol `postgres` del proyecto, o crear una dedicada:

   ```sql
   CREATE ROLE usuario_instalador LOGIN PASSWORD '<clave-generada>';
   GRANT CREATE ON DATABASE postgres TO usuario_instalador;
   GRANT USAGE, CREATE ON SCHEMA public TO usuario_instalador;
   ```

   Cree la cuenta de ejecución:

   ```sql
   CREATE ROLE usuario_app LOGIN PASSWORD '<clave-generada>' BYPASSRLS;
   GRANT service_role TO usuario_app;
   ```

Los roles `anon`, `authenticated` y `service_role` ya existen en Supabase.

### MongoDB Atlas

1. Use un clúster existente con espacio libre o cree uno. La aplicación ocupa menos de 1 MB al inicio.
2. **Elija el nombre de la base** (en los ejemplos, `mi_base`). No hace falta crearla: debe ser **nueva y sin colecciones**, y usar el mismo nombre en todos los comandos y en el `.env`.
3. **Acceso de red** (*Network Access* → *Add IP Address* → *Add Current IP Address*): autorice solo su dirección IP; no use `0.0.0.0/0`.
4. **Usuarios** (*Database Access* → *Add New Database User*; asigne los roles con *Specific Privileges*): `usuario_instalador` con `dbAdmin` y `readWrite` sobre `mi_base`, y `usuario_app` solo con `readWrite` sobre `mi_base`. No use cuentas con permisos globales (`atlasAdmin`, `readWriteAnyDatabase`, `dbAdminAnyDatabase`).
5. Copie la cadena de conexión (*Connect* → *Drivers*, formato `mongodb+srv://…`).

### Formato de las cadenas de conexión

```text
postgres://USUARIO:CLAVE@HOST:5432/BASE?sslmode=verify-full
mongodb+srv://USUARIO:CLAVE@CLUSTER.mongodb.net/mi_base?retryWrites=true&w=majority
```

En las cadenas de toda la guía sustituya `USUARIO` o el nombre de cuenta, `CLAVE`, `HOST`, `BASE` y `CLUSTER` por sus datos; copie `HOST` y `CLUSTER` de las cadenas que muestra cada panel. En Supabase, `BASE` es `postgres`.

Codifique como URL las contraseñas con caracteres especiales. Para MongoDB, el instalador admite solo estas opciones: `directConnection`, `authSource`, `authMechanism`, `tls`, `ssl`, `retryWrites`, `w` y `appName`.

## 4. Instalar las estructuras de las bases

Se crean 10 tablas en PostgreSQL y 8 colecciones en MongoDB, con sus permisos, catálogos y proveedores iniciales. Solo funciona sobre bases **nuevas**: si el destino ya tiene objetos, se rechaza sin modificar nada. No sirve para migrar, respaldar ni reparar datos.

Elija **un** camino. Ambos producen las mismas bases; si no sabe cuál elegir, use el A.

| | Camino A: instalador | Camino B: scripts directos |
|---|---|---|
| Herramientas | Node.js (`npm ci` hecho) | Editor SQL o `psql`, y `mongosh` |
| Confirmación antes de escribir | Una huella que muestra el plan | Una línea que usted edita en el script |
| Repetirlo | No cambia nada | Se rechaza sin cambiar nada |

### Camino A: instalador

**A1. Cargue las cadenas en variables de su terminal.** Las dos de verificación usan la cuenta de ejecución y deben apuntar al mismo servidor y base.

PowerShell:

```powershell
$env:INSTALL_PG_URL = 'postgres://usuario_instalador:CLAVE@HOST:5432/BASE?sslmode=verify-full'
$env:INSTALL_MONGO_URI = 'mongodb+srv://usuario_instalador:CLAVE@CLUSTER.mongodb.net/mi_base?retryWrites=true&w=majority'
$env:VERIFY_PG_URL = 'postgres://usuario_app:CLAVE@HOST:5432/BASE?sslmode=verify-full'
$env:VERIFY_MONGO_URI = 'mongodb+srv://usuario_app:CLAVE@CLUSTER.mongodb.net/mi_base?retryWrites=true&w=majority'
```

Linux (después de cada línea, pegue la cadena y pulse Enter; no se muestra en pantalla ni queda en el historial):

```bash
read -rs INSTALL_PG_URL && export INSTALL_PG_URL
read -rs INSTALL_MONGO_URI && export INSTALL_MONGO_URI
read -rs VERIFY_PG_URL && export VERIFY_PG_URL
read -rs VERIFY_MONGO_URI && export VERIFY_MONGO_URI
```

**A2. Planifique (solo lectura).**

```bash
node scripts/database/cli.mjs plan --store postgres --url-env INSTALL_PG_URL --allow-remote
node scripts/database/cli.mjs plan --store mongo --uri-env INSTALL_MONGO_URI --database mi_base --allow-remote
```

Cada comando muestra `destino:`, `estado:` y `huella del plan:`. Compruebe que el destino sea su servidor y su base y que el estado sea `EMPTY`. **Copie la huella** de cada motor.

| Estado | Significado |
|---|---|
| `EMPTY` | Base vacía: se puede instalar |
| `PARTIAL` | Instalación incompleta: vea [Recuperación](#recuperación) |
| `COMPLETE` | Ya instalada |
| `FOREIGN` o `UNKNOWN` | Contiene otra cosa: use otra base |

**A3. Instale** con la huella de cada plan:

```bash
node scripts/database/cli.mjs install --store postgres --url-env INSTALL_PG_URL --allow-remote --write --confirm-target HUELLA_POSTGRES
node scripts/database/cli.mjs install --store mongo --uri-env INSTALL_MONGO_URI --database mi_base --allow-remote --write --confirm-target HUELLA_MONGO
```

Los comandos terminan mostrando `"executed":true`.

**A4. Verifique.** Cada comando debe mostrar `resultado integral: PASS`.

```bash
node scripts/database/cli.mjs verify --store postgres --url-env INSTALL_PG_URL --app-url-env VERIFY_PG_URL --allow-remote
node scripts/database/cli.mjs verify --store mongo --uri-env INSTALL_MONGO_URI --database mi_base --app-uri-env VERIFY_MONGO_URI --allow-remote
```

| Resultado | Código | Significado |
|---|---|---|
| `PASS` | 0 | Estructura, datos iniciales y permisos correctos |
| `PARCIAL` | 5 | Faltó la cuenta de ejecución para comprobar permisos |
| `FAIL` | 1 | Hay errores; el informe los enumera |

Otros códigos del instalador: `2` uso incorrecto, `3` destino rechazado sin escribir, `4` error interno. También existen los atajos `npm run db:plan`, `db:install`, `db:verify`, `db:status` y `db:resume` (en Windows PowerShell 5.1 escriba el separador como `'--'`).

**A5. Borre las variables** cuando termine:

```powershell
Remove-Item Env:INSTALL_PG_URL, Env:INSTALL_MONGO_URI, Env:VERIFY_PG_URL, Env:VERIFY_MONGO_URI -ErrorAction SilentlyContinue
```

```bash
unset INSTALL_PG_URL INSTALL_MONGO_URI VERIFY_PG_URL VERIFY_MONGO_URI
```

### Camino B: scripts directos

Use `sixseven-postgres.sql` y `sixseven-mongodb.js`, de la carpeta `database/direct/`. Las instrucciones completas (comprobación SHA-256, línea de confirmación, ejecución y comprobación) están en la [guía de los scripts directos](database/direct/README.md). Antes de ejecutarlos, cree las cuentas del paso 3. Después continúe con el paso 5.

## 5. Configurar el archivo .env

La aplicación lee su configuración de un único archivo: `projects/rest-api/options_api/.env`. Créelo a partir del ejemplo:

```bash
cp projects/rest-api/options_api/.env.example projects/rest-api/options_api/.env
```

En PowerShell: `Copy-Item projects/rest-api/options_api/.env.example projects/rest-api/options_api/.env`.

Ábralo con un editor de texto (en Windows, `notepad projects\rest-api\options_api\.env`; en Linux, `nano projects/rest-api/options_api/.env`). Todas las líneas siguientes ya existen en el archivo: complete su valor, sin duplicarlas ni borrar las demás, y guarde.

```dotenv
INTEGRATION_PROFILE=F2A_PERSISTENCE
SUPABASE_ENABLED=true
MONGODB_ENABLED=true
ALPACA_ENABLED=false
IBKR_ENABLED=false
WEBULL_ENABLED=false
SUPABASE_URL=https://<ref>.supabase.co
SUPABASE_DB_URL=postgres://usuario_app:CLAVE@HOST:5432/BASE?sslmode=verify-full
SUPABASE_SERVICE_ROLE_KEY=<clave de servicio del proyecto>
MONGODB_URI=mongodb+srv://usuario_app:CLAVE@CLUSTER.mongodb.net/mi_base?retryWrites=true&w=majority
MONGODB_DATABASE=mi_base
SESSION_SIGNING_KEY=<cadena aleatoria larga>
CREDENTIAL_ENCRYPTION_KEY=<otra cadena aleatoria larga>
```

- Mantenga los seis primeros valores exactamente así: con `F2A_PERSISTENCE` la aplicación rechaza otros. Las tres líneas `*_ENABLED=false` no impiden conectar brokers: sus cuentas se registran desde la aplicación (paso 9).
- `SESSION_SIGNING_KEY` protege las sesiones y `CREDENTIAL_ENCRYPTION_KEY` cifra las credenciales de broker guardadas. Sin la primera la aplicación funciona en modo local sin verificar la identidad; sin la segunda no guarda credenciales. Genere cada una por separado con el comando del [paso 3](#contraseñas-y-claves-aleatorias).

- `.env` está excluido de Git. No lo comparta.

Todas las variables se describen en [configuración](docs/configuracion.md).

## 6. Ejecutar la aplicación

En la misma terminal donde definió `NODE_EXTRA_CA_CERTS` (si usa Supabase remoto):

```bash
npm run dev
```

El comando comprueba versiones y puertos, compila el API y arranca el API (puerto 3000) y la interfaz (puerto 5173). Está en marcha cuando aparecen `[dev] API en http://127.0.0.1:3000 responde UP` y `[dev] Interfaz: http://localhost:5173`. Deje esa terminal abierta mientras use la aplicación. Para usar otro puerto en la interfaz: `npm run dev -- --ui-port 5176` (en PowerShell 5.1: `npm run dev '--' --ui-port 5176`). Detenga con Ctrl+C.

## 7. Verificar el funcionamiento

1. Abra <http://localhost:5173>: debe cargar la pantalla de acceso. Use `localhost`, no `127.0.0.1`.
2. Abra <http://127.0.0.1:3000/api/v1/health>: responde `UP`. Esto solo confirma que el API está en marcha, no que las bases estén conectadas.
3. Compruebe las dos bases pidiendo los catálogos de cada una desde una **segunda terminal** (sin cerrar la primera):

   PowerShell:

   ```powershell
   foreach ($ds in 'POSTGRES_SUPABASE','MONGODB') { (Invoke-RestMethod -Uri http://localhost:5173/api/v2/catalogs -Headers @{ 'X-Datastore-Mode' = $ds }).data.Count }
   ```

   Linux:

   ```bash
   for ds in POSTGRES_SUPABASE MONGODB; do curl -s -H "X-Datastore-Mode: $ds" http://localhost:5173/api/v2/catalogs | head -c 120; echo; done
   ```

   En PowerShell debe imprimirse `7` dos veces. En Linux deben aparecer dos respuestas que empiecen por `{"status":"success"`. Un mensaje de error indica que esa base no está bien configurada: revise el `.env` y reinicie `npm run dev`.

## 8. Primer acceso y uso básico

1. En la pantalla de acceso abra **Crear cuenta**, escriba nombre, correo y contraseña (mínimo 8 caracteres) y confirme. Después, en **Iniciar sesión**, escriba el correo y la contraseña y elija dónde trabajar (PostgreSQL / Supabase o MongoDB); cada almacén guarda sus propios datos.
2. La pantalla siguiente pide una cuenta PAPER. Si todavía no tiene una, elija **Entrar sin cuenta (solo análisis)**. El acceso es correcto cuando aparece el menú de la aplicación.
3. En **Conexiones**, registre sus cuentas PAPER y las credenciales de proveedores de datos que tenga (paso 9). Sin ellas, los análisis que dependen de datos de mercado se muestran como no disponibles.
4. En **Estrategias** elija un modo: **Buscar oportunidades**, **Analizar un activo** o **Comparar estrategias**.
5. Desde un resultado puede **preparar una orden**: revise la verificación previa y confirme. Con la configuración de esta guía, la orden **no se envía** al broker.

Más detalle en [interfaz](docs/frontend.md).

## 9. Configuración opcional: proveedores, Gemini y brokers PAPER

| Función | Qué necesita |
|---|---|
| Datos de mercado (cotizaciones, opciones, noticias, fundamentales) | Credenciales de los proveedores (Alpaca, Finnhub, Tradier y otros), registradas en la aplicación o en el `.env` según el proveedor ([configuración](docs/configuracion.md)) |
| Asistente explicativo | `GEMINI_API_KEY` en el `.env` |
| Alpaca, Webull o IBKR en modo PAPER | Una cuenta de práctica y su registro en Conexiones ([guía de brokers](docs/guia-brokers-ibkr-webull.md)) |

El envío de órdenes está deshabilitado. Para habilitarlo, y para instalar el conector de IBKR por Trader Workstation, siga la [guía de brokers](docs/guia-brokers-ibkr-webull.md). Use únicamente cuentas PAPER.

## Errores frecuentes

| Mensaje | Qué hacer |
|---|---|
| `CONFIG_INVALID` al arrancar | Falta o sobra una variable; el mensaje indica sus nombres |
| `MISSING_CREDENTIALS` | La variable indicada con `--url-env` o `--uri-env` no existe en la terminal |
| `INVALID_TARGET` | Revise la cadena: opciones no admitidas, falta `--database` o `--allow-remote`, o `sslmode` insuficiente |
| `CONNECTION_FAILED` | Revise red, acceso IP, usuario, contraseña y certificado |
| `SELF_SIGNED_CERT_IN_CHAIN` | Falta `NODE_EXTRA_CA_CERTS` (paso 3) |
| `NOT_DISPOSABLE` | Escritura en una base local sin marca de prueba (vea el anexo) |
| `INCOMPATIBLE_TARGET` | La base ya contiene otros objetos: use una nueva |
| `CONFIRMATION_MISMATCH` | La huella no coincide: vuelva a planificar |
| `RESUME_REQUIRED` | Hay una instalación incompleta: vea Recuperación |
| `npm.ps1` no se puede cargar (PowerShell) | Escriba `npm.cmd` en lugar de `npm` |
| Puerto ocupado | Libérelo o use `--ui-port`. Si cambia `PORT`, defina `SIXSEVEN_API_PROXY` solo en `projects/frontend/options-ui/.env` |

## Recuperación

- **Instalación interrumpida** (`PARTIAL`): complete lo pendiente con la huella del plan.

  ```bash
  node scripts/database/cli.mjs resume --store mongo --uri-env INSTALL_MONGO_URI --database mi_base --allow-remote --write --confirm-target HUELLA
  ```

- **`LOCK_ACTIVE`:** un instalador anterior dejó un bloqueo. Compruebe que ese proceso ya no existe, espere 60 segundos y repita `resume` añadiendo `--release-stale-lock RUN_ID`, con el identificador que muestra el mensaje.
- **`SEEDS_MISSING`:** falta un dato inicial. Corríjalo en la base o use una base nueva.
- Los cambios que haga después de instalar (por ejemplo, desactivar un proveedor) se conservan; `verify` los informa sin considerarlos errores.

No hay procedimientos de migración, respaldo ni reversión; use las herramientas de su plataforma. Esta instalación está pensada para uso académico y no acredita la seguridad de un entorno de producción.

## Anexo: prueba local con contenedores

Permite probar la instalación en su equipo, sin Supabase ni Atlas, con Docker. El instalador solo escribe en bases locales cuyo nombre empiece por `inst_`, `ci_`, `api_`, `dep_` o `mig_` y que tengan la marca de prueba `sixseven_local_sandbox`.

```bash
docker network create proyecto-ens
docker run -d --name proyecto-ens-pg --network proyecto-ens -e POSTGRES_PASSWORD=<clave-admin> -p 127.0.0.1:56470:5432 postgres:17
docker run -d --name proyecto-ens-mongo -e MONGO_INITDB_ROOT_USERNAME=root -e MONGO_INITDB_ROOT_PASSWORD=<clave-root> -p 127.0.0.1:57170:27017 mongo:8.0.17
# espere a que ambos contenedores acepten conexiones
docker exec proyecto-ens-pg psql -U postgres -c "CREATE DATABASE sixseven_local_sandbox" -c "CREATE DATABASE api_ens"
docker exec proyecto-ens-pg psql -U postgres -d api_ens -c "CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS; CREATE ROLE authenticator LOGIN NOINHERIT PASSWORD '<clave-authenticator>'; GRANT anon, authenticated, service_role TO authenticator; GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;"
docker exec proyecto-ens-mongo mongosh --quiet -u root -p <clave-root> --authenticationDatabase admin --eval 'db.getSiblingDB("sixseven_local_sandbox").createCollection("marker")'
```

- Instale con `postgres://postgres:<clave-admin>@127.0.0.1:56470/api_ens` y `mongodb://root:<clave-root>@127.0.0.1:57170/?authSource=admin&directConnection=true`, con `--database inst_ens` y **sin** `--allow-remote`.
- Cree `usuario_app` en ambos motores como en el paso 3. En MongoDB: `db.getSiblingDB("inst_ens").createUser({user:"usuario_app",pwd:"<clave>",roles:[{role:"readWrite",db:"inst_ens"}]})`, con la cadena `…/inst_ens?authSource=inst_ens&directConnection=true`.
- La aplicación necesita además PostgREST. Inícielo **después** de instalar:

  1. Genere el secreto de PostgREST y la clave de servicio firmada con él:

     ```bash
     node -e "const c=require('node:crypto'),b=o=>Buffer.from(JSON.stringify(o)).toString('base64url');const s=c.randomBytes(32).toString('hex'),h=b({alg:'HS256',typ:'JWT'})+'.'+b({role:'service_role'});console.log('PGRST_JWT_SECRET='+s);console.log('SUPABASE_SERVICE_ROLE_KEY='+h+'.'+c.createHmac('sha256',s).update(h).digest('base64url'))"
     ```

  2. Arranque el contenedor con la clave de `authenticator` y el secreto que acaba de generar:

     ```bash
     docker run -d --name proyecto-ens-rest --network proyecto-ens -p 127.0.0.1:56471:3000 -e PGRST_DB_URI="postgres://authenticator:<clave-authenticator>@proyecto-ens-pg:5432/api_ens" -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e PGRST_JWT_SECRET=<secreto-generado> postgrest/postgrest:v12.2.3
     ```

  3. En el `.env` del paso 5 use estos valores (la clave de servicio es la línea `SUPABASE_SERVICE_ROLE_KEY` generada):

     ```dotenv
     SUPABASE_URL=http://127.0.0.1:56471
     SUPABASE_DB_URL=postgres://usuario_app:<clave>@127.0.0.1:56470/api_ens
     SUPABASE_SERVICE_ROLE_KEY=<clave de servicio generada>
     MONGODB_URI=mongodb://usuario_app:<clave>@127.0.0.1:57170/inst_ens?authSource=inst_ens&directConnection=true
     MONGODB_DATABASE=inst_ens
     ```

## Recursos complementarios

Los videos explicativos y los recursos para instalar, configurar y utilizar SIXSEVEN están en la [carpeta de Google Drive](https://drive.google.com/drive/folders/1FpWGxiZuISBVVSexnh5fNt4ahuA6rLYx?usp=sharing).
