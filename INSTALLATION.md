# Guía de instalación

Esta guía instala SIXSEVEN desde cero con persistencia completa: **PostgreSQL** (por ejemplo Supabase) y **MongoDB** (por ejemplo Atlas), perfil `F2A_PERSISTENCE`. Está pensada para cualquier persona que clone el repositorio, sin conocimientos previos del proyecto. Para una visión general, vea el [README](README.md).

**Usted elige todo lo que es suyo:** sus cuentas de Supabase y MongoDB Atlas, los nombres de proyectos, regiones y clústeres, la base de datos, las cuentas administrativa y de ejecución, las contraseñas, las claves de API, los puertos y las claves de sesión y cifrado. Los nombres que aparecen aquí (`sixseven_app`, `sixseven_install`, `sixseven_entrega`, `sixseven`) son **ejemplos sustituibles**, no requisitos. Nada de esta guía depende de la infraestructura de nadie más.

## Estado de verificación de esta guía

| Parte | Estado |
|---|---|
| Instalación de dependencias, `npm run dev`, instalador de bases (`plan`, `install`, `verify`, `status`) y los **scripts directos** sobre **PostgreSQL 17, MongoDB 8 y PostgREST locales** | Comprobado en Windows (el instalador y `npm run dev` también en Linux); macOS no verificado |
| **Supabase** (proyecto gratuito nuevo, conexión directa con `verify-full`) y **MongoDB Atlas** (clúster gratuito, bases nuevas, `mongodb+srv` con TLS): instalador (Camino A), scripts directos (Camino B), `db:verify`, `db:status`, idempotencia, PostgREST real con la clave de servicio y la aplicación con `F2A_PERSISTENCE` | **Comprobado en destinos remotos reales** (diciembre de 2026) con cuentas de ejecución separadas de las administrativas |
| *Pooler* de Supabase en modo sesión; ejecución de `sixseven-postgres.sql` pegado en el **editor SQL del panel** de Supabase; pasos concretos de los **paneles** (menús que cambian); capacidad de un clúster Atlas casi lleno | **NO verificados.** El script SQL se ejecutó contra un proyecto real de Supabase mediante un **cliente PostgreSQL** (una petición con TLS `verify-full`), **no** desde el editor SQL del panel. Confirme los menús en la documentación oficial (enlaces en cada paso) |

Si un paso remoto falla de una forma que esta guía no describe, no continúe sobre una base con datos: tanto el instalador como los scripts rechazan destinos con objetos previos y no modifican lo que no crearon.

## Qué hace y qué no hace

Ambos caminos crean en una base **nueva** las 10 tablas de PostgreSQL y las 8 colecciones de MongoDB que la aplicación necesita, con sus restricciones, índices, validadores y permisos, y siembran los catálogos y la configuración inicial de proveedores. **No** son herramientas de migración, transferencia de datos, respaldo ni reversión; no crean usuarios, roles ni credenciales; no deben ejecutarse sobre bases con datos sin comprobar antes su compatibilidad (si encuentran objetos previos, se rechazan sin escribir).

## Elija su camino

| | **Camino A — instalador automatizado** | **Camino B — scripts directos** |
|---|---|---|
| Qué es | los comandos `db:*` de npm (`scripts/database/cli.mjs`) | `sixseven-postgres.sql` y `sixseven-mongodb.js` ([database/direct](database/direct/README.md)) |
| Necesita | Node.js, npm y `npm ci` | Solo un editor SQL o `psql`, y `mongosh`; **sin dependencias de npm** |
| Destino | Pide un plan y su huella antes de escribir | Pide editar una línea de confirmación antes de escribir |
| Segunda ejecución | No cambia nada | Se rechaza sin cambiar nada |
| Resultado | Las mismas bases funcionalmente equivalentes y la misma aplicación | |

Elija **uno** de los dos y luego continúe en [Configuración común de la aplicación](#configuración-común-de-la-aplicación). Si ya tiene ambas bases preparadas con cualquiera de los dos, salte directamente a esa sección. Los scripts del Camino B también pueden distribuirse como archivos sueltos (por ejemplo en una carpeta compartida); es una copia de comodidad y **no** es necesaria para instalar: las copias idénticas están en `database/direct/` y se comprueban con `SHA256SUMS.txt`.

## Qué es suyo y qué lo exige el producto

| Lo elige usted | Lo exige el producto (no cambia) |
|---|---|
| Cuenta, proyecto, clúster, región, nombre de la base de MongoDB, contraseñas, nombres de las cuentas de ejecución e instalación, puertos, claves de sesión y cifrado | Las 10 tablas, 8 colecciones, campos, restricciones, índices, validadores, el registro de instalación (esquema `sixseven_installation` en PostgreSQL; colección `sixseven_schema_migrations` en MongoDB) y los roles que aporta la plataforma de PostgreSQL: `anon`, `authenticated` y `service_role` |

**Cómo se determina el destino.** *PostgreSQL:* el destino es lo que dice la cadena de conexión (servidor, puerto, usuario y base); el instalador no tiene otro parámetro. Cada proyecto de Supabase es un servidor y una base distintos, así que elegir el proyecto es elegir su cadena de conexión: compruebe en `plan` que `destino:` muestra su servidor y su base antes de instalar. *MongoDB:* el nombre de la base **siempre se indica de forma explícita** (`--database` en el instalador; `DATABASE_NAME` en el script) y debe ser **el mismo** en todos los sitios donde aparece: `db:plan`, `db:install`, `db:resume`, `db:verify`, `db:status`, `MONGODB_DATABASE` del `.env`, la ruta de las cadenas de conexión de las cuentas cuando corresponda (`…/<su-base>?authSource=…`) y el alcance de los permisos de cada cuenta. Una base de MongoDB se crea sola al escribir en ella; no hace falta crearla antes, pero debe ser **nueva y sin colecciones**.

## Tres clases de credenciales

| Clase | Para qué | Dónde vive | Permisos |
|---|---|---|---|
| **Administrativas** | Crear las estructuras (Camino A: `plan`, `install`, `resume`; Camino B: ejecutar el script) | Solo variables de su terminal: `INSTALL_PG_URL` e `INSTALL_MONGO_URI` (nombres sugeridos; la CLI lee el nombre que usted indique con `--url-env`/`--uri-env`) | PostgreSQL: propietario de la base (en Supabase, el rol `postgres` del proyecto). MongoDB: usuario con los roles `dbAdmin` y `readWrite` **solo sobre su base** |
| **De verificación** | `verify` en modo integral (planos de seguridad) | Variables temporales, p. ej. `VERIFY_PG_URL` y `VERIFY_MONGO_URI`, que apuntan a la **cuenta de ejecución** | Las mismas de la cuenta de ejecución |
| **De ejecución** | Lo que usa la aplicación en marcha | `projects/rest-api/options_api/.env` | PostgreSQL: rol con `LOGIN`, `BYPASSRLS` y pertenencia a `service_role` (sin ser superusuario ni propietario) más la clave de API `service_role` del proyecto. MongoDB: usuario con `readWrite` **solo sobre su base** |

Reglas: las administrativas nunca se escriben en `.env` ni en archivos; no use `MONGODB_URI` ni ningún nombre con prefijo `SIXSEVEN_`, `SUPABASE_`, `MONGODB_`, `ALPACA_`, `IBKR_`, `WEBULL_` o `INTEGRATION_` para ellas (el API rechaza variables desconocidas con esos prefijos si quedan en el entorno); y se **retiran de la sesión antes de arrancar la aplicación**. Guarde las contraseñas en un gestor de contraseñas; no las pegue en chats, capturas ni archivos versionados.

## Preparación común (ambos caminos)

Los pasos de los paneles de Supabase y Atlas **no están verificados** en esta guía; los nombres de menús cambian. Documentación oficial: [Supabase](https://supabase.com/docs) (conexión a la base: <https://supabase.com/docs/guides/database/connecting-to-postgres>; SSL: <https://supabase.com/docs/guides/platform/ssl-enforcement>; claves de API: <https://supabase.com/docs/guides/getting-started/api-keys>) y [MongoDB Atlas](https://www.mongodb.com/docs/atlas/) (lista de acceso IP: <https://www.mongodb.com/docs/atlas/security/ip-access-list/>; conexión: <https://www.mongodb.com/docs/atlas/driver-connection/>; usuarios de base de datos: <https://www.mongodb.com/docs/atlas/security-add-mongodb-users/>).

### P1. Clonar el repositorio y preparar Node.js

Necesario en ambos caminos para configurar y ejecutar la aplicación (el Camino B no lo necesita para preparar las bases, solo para ejecutar la aplicación).

```bash
git clone <URL-DEL-REPOSITORIO> sixseven
cd sixseven
```

Instale Node.js 24 (`>=24 <25`; incluye npm 11 en las versiones recientes) desde nodejs.org o con su gestor de versiones y compruebe `node --version` (v24.x) y `npm --version` (11.x). Después, `npm ci`.

### P2. PostgreSQL (Supabase)

1. Cree una cuenta en Supabase y un **proyecto nuevo** (nombre, región y contraseña de la base los define usted; guárdela en un gestor de contraseñas).
2. Del panel necesita tres datos: la **cadena de conexión** a PostgreSQL (*Connect*), la **URL del proyecto** (`https://<ref>.supabase.co`) y una **clave de API de servicio** (*Project Settings* → *API Keys*: en los proyectos nuevos es una *secret key* `sb_secret_…`; también puede existir la clave heredada `service_role`). Con una clave `sb_secret_…` se comprobó que PostgREST la acepta enviada en la cabecera `apikey`, con o sin `Authorization: Bearer`; con la clave pública (`anon` / *publishable*) las tablas de SIXSEVEN responden `permission denied` (HTTP 401) y sin clave, HTTP 401. Esa clave es un secreto: se guarda solo en `SUPABASE_SERVICE_ROLE_KEY` del `.env` del API.
3. *Conexión.* La cadena directa de Supabase usa IPv6; según su documentación, una red solo IPv4 necesita el complemento IPv4 o el *pooler* en **modo sesión** (puerto 5432). Con el instalador **no** use el *pooler* en modo transacción (puerto 6543): usa bloqueos consultivos de sesión. La **conexión directa por IPv6** se comprobó con el instalador, el script y la aplicación; el ***pooler* en modo sesión NO está verificado**.
4. *TLS y certificado raíz.* Un destino remoto exige `sslmode=verify-full`. En el panel: *Project Settings* → *Database* → *SSL Configuration* → **Download certificate**; guarde el archivo `.crt` en una ruta fija de su equipo (Supabase también lo publica en su documentación de SSL). Con el almacén de certificados del sistema `verify-full` **falla** (`SELF_SIGNED_CERT_IN_CHAIN`). El instalador y el API (que usan Node.js) no admiten `sslrootcert` en la cadena: indique el certificado con la variable `NODE_EXTRA_CA_CERTS` **en la misma terminal y antes de** ejecutar el instalador y `npm run dev` (verificado con ambos):

   PowerShell:

   ```powershell
   $env:NODE_EXTRA_CA_CERTS = 'C:\ruta\a\supabase-root.crt'
   ```

   POSIX:

   ```bash
   export NODE_EXTRA_CA_CERTS=/ruta/a/supabase-root.crt
   ```

   `NODE_EXTRA_CA_CERTS` solo afecta a Node.js (instalador y API). Los clientes PostgreSQL como `psql` usan su propio mecanismo: `sslmode=verify-full` junto con `sslrootcert=/ruta/a/supabase-root.crt` en su cadena o `PGSSLROOTCERT`. **No** debilite la verificación (`require`/`disable`) para que funcione: el instalador lo rechaza.
5. *Roles de la plataforma.* `anon`, `authenticated` y `service_role` los aporta Supabase; ni el instalador ni el script los crean.
6. *Cuenta administrativa.* El instalador y el script necesitan una cuenta que pueda crear esquemas y tablas en la base. Puede usar el rol `postgres` del proyecto con la contraseña que definió al crearlo (restablecerla está en los ajustes de la base). **Cuenta administrativa dedicada, comprobada con el instalador y con el script** (ejecutada desde el editor SQL, o con una sesión administrativa, como `postgres`):

   ```sql
   CREATE ROLE sixseven_install LOGIN PASSWORD '<clave-generada>';
   GRANT CREATE ON DATABASE postgres TO sixseven_install;
   GRANT USAGE, CREATE ON SCHEMA public TO sixseven_install;
   ```

   Con esos permisos la cuenta creó todas las tablas, revocó y concedió los privilegios y cerró la instalación, y `db:verify` dio PASS. Sustituya `postgres` en `ON DATABASE` si su base tiene otro nombre (`SELECT current_database();`).
7. *Cuenta de ejecución* (indistintamente antes o después de instalar), con la cuenta administrativa:

   ```sql
   CREATE ROLE sixseven_app LOGIN PASSWORD '<clave-generada>' BYPASSRLS;
   GRANT service_role TO sixseven_app;
   ```

   Se comprobó en PostgreSQL local y en proyectos reales de Supabase **ejecutando estas sentencias con una sesión administrativa del proyecto** (sesión de la API de gestión con el rol `postgres`): la creación del rol con `BYPASSRLS` funcionó y el plano `conexion_directa` de `verify` pasó con él. **No se comprobó** que un inicio de sesión directo con el usuario `postgres` y su contraseña pueda hacer lo mismo; si no puede, `verify` lo informará. **No** use indiscriminadamente una cuenta administrativa como cuenta de ejecución.

### P3. MongoDB (Atlas)

1. Cree una cuenta en MongoDB Atlas. Puede usar un **proyecto y clúster existentes** o crear unos nuevos (por ejemplo un clúster gratuito); en cualquiera de los dos casos necesita: (a) **capacidad suficiente** (el producto ocupa menos de 1 MB inicialmente; un clúster gratuito de 512 MB sobra si no está lleno de otros datos; compruébelo en las métricas del clúster), (b) una base **nueva** que no use nadie más y (c) cuentas con los permisos indicados abajo.
2. *Elija el nombre de la base* (por ejemplo `sixseven_entrega`). No hace falta crearla antes. Úsela igual en todos los comandos y en `MONGODB_DATABASE`.
3. *Acceso de red.* En la lista de acceso IP del proyecto autorice solo la dirección desde la que trabajará (Atlas ofrece añadir su IP actual); **no** use `0.0.0.0/0`. Sin esto la conexión falla con `CONNECTION_FAILED`.
4. *Cuentas* (en Atlas: *Database Access*; privilegios específicos por rol y base):
   - **Administrativa** (por ejemplo `sixseven_install`): los roles `dbAdmin` y `readWrite` **sobre su base únicamente**. Se comprobó en MongoDB 8 local que ese par de roles basta para crear colecciones, validadores, índices y datos de la instalación; en Atlas se comprobó con el instalador y con el script directo (cuentas limitadas a su base), y la cuenta de ejecución con `readWrite` solo en su base pasa el plano `cuenta_aplicacion`.
   - **De ejecución** (por ejemplo `sixseven_app`): solo `readWrite` sobre su base. `verify` la rechaza si tiene privilegios de más (otras bases, clúster, administración de usuarios).
   - No reutilice cuentas con privilegios globales (`atlasAdmin`, `readWriteAnyDatabase`, `dbAdminAnyDatabase`) para estos fines.
5. *Cadena de conexión.* Del panel (*Connect* → *Drivers*) con formato `mongodb+srv://…`. Ejemplos con el formato que acepta la CLI (sustituya los marcadores; **no** escriba contraseñas reales en archivos del repositorio):

   ```text
   postgres://USUARIO:CLAVE@HOST:5432/BASE?sslmode=verify-full
   mongodb+srv://USUARIO:CLAVE@CLUSTER.mongodb.net/?retryWrites=true&w=majority
   ```

   Para MongoDB la CLI acepta solo estas opciones: `directConnection`, `authSource`, `authMechanism`, `tls`, `ssl`, `retryWrites`, `w`, `appName`. Escriba la contraseña codificada como URL si contiene caracteres especiales. Un destino remoto exige TLS (`mongodb+srv` ya lo activa).

## Camino A — instalador automatizado

### A1. Cargar las credenciales administrativas solo en esta sesión

PowerShell:

```powershell
$env:INSTALL_PG_URL = 'postgres://USUARIO:CLAVE@HOST:5432/BASE?sslmode=verify-full'
$env:INSTALL_MONGO_URI = 'mongodb+srv://USUARIO:CLAVE@CLUSTER.mongodb.net/?retryWrites=true&w=majority'
```

POSIX (bash/zsh):

```bash
read -rs INSTALL_PG_URL && export INSTALL_PG_URL        # pegue la cadena y pulse Enter
read -rs INSTALL_MONGO_URI && export INSTALL_MONGO_URI
```

Para verificar (A5) cargue también la cuenta de ejecución como variables de verificación. La cuenta de verificación debe apuntar al **mismo servidor, puerto y base** que la administrativa; la CLI lo comprueba.

PowerShell:

```powershell
$env:VERIFY_PG_URL = 'postgres://sixseven_app:CLAVE@HOST:5432/BASE?sslmode=verify-full'
$env:VERIFY_MONGO_URI = 'mongodb+srv://USUARIO_APP:CLAVE@CLUSTER.mongodb.net/BASE?retryWrites=true&w=majority'
```

POSIX:

```bash
read -rs VERIFY_PG_URL && export VERIFY_PG_URL
read -rs VERIFY_MONGO_URI && export VERIFY_MONGO_URI
```

### A2. Planificar (`db:plan`) y comprobar destino y huella

El plan es de solo lectura. PostgreSQL toma la base de la cadena; MongoDB exige `--database`; un destino remoto exige `--allow-remote`.

**En Windows PowerShell 5.1 escriba `'--'` entre comillas** (sin comillas PowerShell lo elimina y npm interpreta las opciones). En bash/zsh se escribe `--`. También puede usar `node scripts/database/cli.mjs plan ...`, idéntico en todas las plataformas. En los ejemplos, `sixseven` es el **nombre de base de MongoDB que usted eligió**.

PowerShell:

```powershell
npm run db:plan '--' --store postgres --url-env INSTALL_PG_URL --allow-remote
npm run db:plan '--' --store mongo --uri-env INSTALL_MONGO_URI --database sixseven --allow-remote
```

POSIX:

```bash
npm run db:plan -- --store postgres --url-env INSTALL_PG_URL --allow-remote
npm run db:plan -- --store mongo --uri-env INSTALL_MONGO_URI --database sixseven --allow-remote
```

Salida: `destino: …`, `estado: EMPTY`, `huella del plan: <16 caracteres>` y las acciones que se ejecutarían. Compruebe que `destino` es el servidor y la base que usted quiere y que `estado` es `EMPTY`. **Anote la huella de cada motor**: es la confirmación de que usted vio ese destino.

| Estado | Significado |
|---|---|
| `EMPTY` | Base vacía: se puede instalar |
| `PARTIAL` | Instalación parcial reconocida: use `resume` (ver [Recuperación](#recuperación)) |
| `COMPLETE` | Ya instalada: `install` no cambia nada |
| `FOREIGN` / `UNKNOWN` | Objetos previos, registro histórico, versión futura o checksum distinto: **se rechaza**; no use esta base |

### A3. Instalar (`db:install`), un motor por vez

Sin `--write` solo planifica. Con `--write` exige `--confirm-target` con la huella del plan.

PowerShell:

```powershell
npm run db:install '--' --store postgres --url-env INSTALL_PG_URL --allow-remote --write --confirm-target HUELLA_POSTGRES
npm run db:install '--' --store mongo --uri-env INSTALL_MONGO_URI --database sixseven --allow-remote --write --confirm-target HUELLA_MONGO
```

POSIX:

```bash
npm run db:install -- --store postgres --url-env INSTALL_PG_URL --allow-remote --write --confirm-target HUELLA_POSTGRES
npm run db:install -- --store mongo --uri-env INSTALL_MONGO_URI --database sixseven --allow-remote --write --confirm-target HUELLA_MONGO
```

Resultado correcto: PostgreSQL `{"executed":true,"phases":["schema","seeds"]}`; MongoDB `{"executed":true,"steps":[…]}`. Si el destino cambió entre el plan y la escritura, la CLI se rechaza con `INCOMPATIBLE_TARGET` sin escribir; si la huella no coincide, `CONFIRMATION_MISMATCH`.

### A4. Crear las cuentas de ejecución

Si todavía no lo hizo, cree `sixseven_app` y la cuenta de MongoDB como indican P2 y P3.

### A5. Verificar (`db:verify`) y comprobar el estado (`db:status`)

PowerShell:

```powershell
npm run db:verify '--' --store postgres --url-env INSTALL_PG_URL --app-url-env VERIFY_PG_URL --allow-remote
npm run db:verify '--' --store mongo --uri-env INSTALL_MONGO_URI --database sixseven --app-uri-env VERIFY_MONGO_URI --allow-remote
npm run db:status '--' --store mongo --uri-env INSTALL_MONGO_URI --database sixseven --allow-remote
```

POSIX:

```bash
npm run db:verify -- --store postgres --url-env INSTALL_PG_URL --app-url-env VERIFY_PG_URL --allow-remote
npm run db:verify -- --store mongo --uri-env INSTALL_MONGO_URI --database sixseven --app-uri-env VERIFY_MONGO_URI --allow-remote
npm run db:status -- --store mongo --uri-env INSTALL_MONGO_URI --database sixseven --allow-remote
```

Salida correcta (PostgreSQL):

```text
estado: COMPLETE
resultado estructural: PASS
resultado integral: PASS
estructura: PASS
semillas: PASS
seguridad/administracion: PASS
seguridad/postgrest_service_role: PASS
seguridad/conexion_directa: PASS
```

**Alcance de `seguridad/postgrest_service_role`:** comprueba los privilegios efectivos del rol `service_role` consultando el catálogo de PostgreSQL; **no** hace ninguna petición HTTP. Las peticiones HTTP reales a PostgREST autenticadas con la clave de servicio, con la clave pública y sin clave **sí se hicieron durante la validación**, tanto con un PostgREST local como con proyectos reales de Supabase (HTTP 200, `permission denied` y 401 respectivamente); usted puede repetirlas con `curl` (ver el paso C3). MongoDB muestra `estructura`, `semillas` y `seguridad/cuenta_aplicacion`. `db:status` ejecuta la misma consulta de solo lectura.

| Resultado | Código | Significado |
|---|---|---|
| **PASS** | 0 | Estructura, semillas y todos los planos de seguridad correctos |
| **PARCIAL** | 5 | Estructura y semillas correctas, pero algún plano quedó `NO_VERIFICADO` por falta de credencial (p. ej., sin `--app-url-env`): **no es una validación integral** |
| **FAIL** | 1 | Fallo estructural, de semillas o de un plano; el informe lista cada hallazgo |

Códigos de salida de toda la CLI: `0` correcto; `1` resultado integral FAIL; `2` uso incorrecto; `3` destino o paquete rechazado (sin escribir); `4` error interno; `5` resultado integral PARCIAL.

### A6. Retirar las credenciales administrativas y de verificación de la sesión

PowerShell:

```powershell
Remove-Item Env:INSTALL_PG_URL, Env:INSTALL_MONGO_URI, Env:VERIFY_PG_URL, Env:VERIFY_MONGO_URI -ErrorAction SilentlyContinue
```

POSIX:

```bash
unset INSTALL_PG_URL INSTALL_MONGO_URI VERIFY_PG_URL VERIFY_MONGO_URI
```

Continúe en [Configuración común de la aplicación](#configuración-común-de-la-aplicación).

## Camino B — scripts directos

No requiere `npm ci` para preparar las bases. Los dos archivos están en [`database/direct/`](database/direct/README.md) con sus instrucciones detalladas, requisitos, advertencias y la suma SHA-256 de cada uno (`SHA256SUMS.txt`). Cada script se rechaza sin modificar nada si el destino no es una base nueva y vacía, o si usted no confirmó el destino.

### B1. Obtener los scripts y comprobarlos

Están en el repositorio clonado (`database/direct/`). Compruebe la suma SHA-256 de los archivos **originales**, tal como los obtuvo y **antes de editar nada**: `sha256sum -c SHA256SUMS.txt` (en PowerShell: `Get-FileHash <archivo> -Algorithm SHA256` y compare con `SHA256SUMS.txt`); si no coincide, no los ejecute. Después **copie** el script que va a usar y edite **solo la copia**: los originales deben quedar intactos. Si los recibió como archivos sueltos (por ejemplo en una carpeta compartida), `database/direct/README.md` viaja con ellos y es autocontenido.

### B2. PostgreSQL: `sixseven-postgres.sql`

1. Prepare el proyecto como indica P2 (los roles `anon`, `authenticated` y `service_role` deben existir; en Supabase ya existen).
2. **Identifique el proyecto en el panel** (nombre y referencia del proyecto seleccionado) justo antes de ejecutar. En Supabase `current_database()` devuelve `postgres` en **todos** los proyectos: la confirmación del script identifica la base, **no** el proyecto; el proyecto es aquel cuyo editor SQL tiene abierto o al que apunta la cadena de `psql`.
3. En el editor SQL (en Supabase: *SQL Editor* → *New query*) ejecute `SELECT current_database();` y anote el resultado.
4. En su copia, en la línea `confirmacion constant text := 'CONFIRMO_INSTALAR_SIXSEVEN_1.0.0_EN_<BASE>';`, sustituya `<BASE>` por ese resultado.
5. Ejecute **todo** el archivo (la copia editada) de una vez: pegue el contenido en el editor SQL y pulse *Run*, o con `psql`:

   ```bash
   psql "$INSTALL_PG_URL" -v ON_ERROR_STOP=1 -f sixseven-postgres.mi-proyecto.sql
   ```

6. El resultado final muestra `1.0.0 | COMPLETE`. Todo ocurre en una transacción: si algo falla, no queda nada a medias.

### B3. MongoDB: `sixseven-mongodb.js`

1. Prepare el clúster y la cuenta administrativa como indica P3 y elija el nombre de su base nueva.
2. En su copia, edite las dos constantes del principio: `DATABASE_NAME` (su base) y `CONFIRMACION` (`CONFIRMO_INSTALAR_SIXSEVEN_1.0.0_EN_` seguido del mismo nombre).
3. Conéctese con `mongosh` (instálelo desde la [documentación de MongoDB](https://www.mongodb.com/docs/mongodb-shell/install/)) y ejecute el archivo; la cadena viene de una variable de su terminal:

   ```bash
   mongosh "$INSTALL_MONGO_URI" --file sixseven-mongodb.mi-base.js
   ```

4. Debe imprimir `SIXSEVEN 1.0.0: instalacion COMPLETE en la base <su base> (8 colecciones de aplicacion).`

### B4. Comprobar que las bases están preparadas

Con SQL y `mongosh` (ejemplos con la base de MongoDB `sixseven_entrega`):

```sql
SELECT version, phase FROM sixseven_installation.schema_migrations;   -- 1.0.0, COMPLETE
SELECT (SELECT count(*) FROM public.catalogs) AS catalogos, (SELECT count(*) FROM public.f2a_market_data_providers) AS proveedores, (SELECT count(*) FROM public.f2a_users) AS usuarios;   -- 7, 7, 0
```

```javascript
use sixseven_entrega
db.sixseven_schema_migrations.find({}, { phase: 1 })   // phase: 'COMPLETE'
db.catalogs.countDocuments({})                          // 7
db.users.countDocuments({})                             // 0
```

Opcionalmente, con `npm ci` hecho, puede comprobarlas con el instalador exactamente igual que en el Camino A (`db:verify`, `db:status`, sección A5): las bases preparadas con los scripts dan el mismo resultado, y `db:install` sobre ellas no cambia nada. Cree las cuentas de ejecución como indican P2 y P3.

Si el script de MongoDB se interrumpe, queda una instalación **parcial** (nunca marcada `COMPLETE`) que el instalador reconoce: complétela con `db:resume`. Si el proceso muere sin liberar su bloqueo, el instalador lo rechaza (`LOCK_ACTIVE`) mientras haya actividad en los últimos 60 s (el script la renueva en cada paso) y solo permite liberarlo de forma explícita después, con `--release-stale-lock`; si muere en la ventana de milisegundos entre crear el registro y escribir la versión, use una base nueva. Para reinstalar en un destino con una instalación parcial o ajena de PostgreSQL, use una base nueva: el script no repara.

Después de preparar las bases, retire las credenciales administrativas de su terminal (como en A6) y continúe.

## Configuración común de la aplicación

Con ambas bases preparadas por cualquiera de los dos caminos, **comience aquí** (no repita la instalación de las bases).

### C1. Configurar `options_api/.env` con `F2A_PERSISTENCE`

Copie `projects/rest-api/options_api/.env.example` a `projects/rest-api/options_api/.env` (ese es el **único** `.env` del API; no hay `.env` en la raíz). Necesita Node.js y `npm ci` (P1) para ejecutar la aplicación.

PowerShell: `Copy-Item projects/rest-api/options_api/.env.example projects/rest-api/options_api/.env` · POSIX: `cp projects/rest-api/options_api/.env.example projects/rest-api/options_api/.env`

Edite el `.env` (precedencia: variables del proceso > este archivo > valores predeterminados):

```dotenv
INTEGRATION_PROFILE=F2A_PERSISTENCE
SUPABASE_ENABLED=true
MONGODB_ENABLED=true
ALPACA_ENABLED=false
IBKR_ENABLED=false
WEBULL_ENABLED=false
SUPABASE_URL=https://<ref>.supabase.co
SUPABASE_DB_URL=postgres://sixseven_app:CLAVE@HOST:5432/BASE?sslmode=verify-full
SUPABASE_SERVICE_ROLE_KEY=<clave service_role del proyecto>
MONGODB_URI=mongodb+srv://USUARIO_APP:CLAVE@CLUSTER.mongodb.net/BASE?retryWrites=true&w=majority
MONGODB_DATABASE=sixseven
SESSION_SIGNING_KEY=<cadena aleatoria larga>
CREDENTIAL_ENCRYPTION_KEY=<cadena aleatoria larga>
```

- **Obligatorias para la persistencia:** los cinco flags exactamente como arriba (con `F2A_PERSISTENCE` el API rechaza al arrancar cualquier otro valor), `SUPABASE_URL`, `SUPABASE_DB_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `MONGODB_URI` y `MONGODB_DATABASE` (el **mismo** nombre de la base que usó al preparar MongoDB; `BASE` en las cadenas es el nombre de su base).
- **Su infraestructura:** las URL, la base, las cuentas y las claves de las líneas anteriores; ningún valor es del equipo ni del semestre.
- **Necesarias para funciones concretas (opcionales):** `SESSION_SIGNING_KEY` firma las sesiones (sin ella el API opera en modo local no verificado); `CREDENTIAL_ENCRYPTION_KEY` cifra las credenciales de broker guardadas (sin ella no se guardan). Genere cada una de forma independiente (dos ejecuciones, dos valores distintos) y no las reutilice entre entornos:

  ```
  node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
  ```

  Pegue cada resultado solo en su `.env`, nunca en el repositorio ni en el chat.
- **Proveedores y brokers:** las claves de proveedores de datos, IA y brokers dependen de la función que quiera activar (nunca con credenciales reales de trading; solo PAPER). La instalación no habilita la transmisión de órdenes: deje sin definir `ENABLE_ORDER_TRANSMISSION`, `TRANSMISSION_GATE_OPEN`, `LOCAL_OPTIONS_BROKERS` y `LOCAL_PAPER_OPTIONS_SCOPE` (`npm run dev` entrega por sí mismo `LOCAL_OPTIONS_BROKERS` con los tres brokers al API, pero sin la compuerta abierta nada se transmite). Para operar con cuentas PAPER de Alpaca, Webull o IBKR (incluidas las dependencias Python de IBKR) siga la [guía de brokers](docs/guia-brokers-ibkr-webull.md). Detalle de cada variable en [configuración](docs/configuracion.md).

### C2. Ejecutar la aplicación

```bash
npm run dev
```

Si usa Supabase remoto con `verify-full`, defina `NODE_EXTRA_CA_CERTS` (P2, paso 4) en esa misma terminal antes de ejecutar este comando. El comando compila siempre el API (`npm run build:api`), comprueba versiones, `node_modules` y puertos, y arranca el API (puerto 3000) y la interfaz (puerto 5173). Para otro puerto de la interfaz: `npm run dev -- --ui-port 5176` (en PowerShell 5.1: `npm run dev '--' --ui-port 5176`). Detalle de puertos, proxy y cierre en [configuración](docs/configuracion.md).

### C3. Comprobar que todo funciona

1. Abra <http://localhost:5173> (o el puerto de `--ui-port`): debe cargar la interfaz.
2. `GET http://127.0.0.1:3000/api/v1/health` responde `UP`: **solo** indica que el proceso del API responde; no acredita persistencia ni proveedores.
3. Compruebe **cada almacén** a través del proxy de la interfaz (el encabezado `X-Datastore-Mode` elige el almacén):

   PowerShell:

   ```powershell
   foreach ($ds in 'POSTGRES_SUPABASE','MONGODB') { (Invoke-RestMethod -Uri http://localhost:5173/api/v2/catalogs -Headers @{ 'X-Datastore-Mode' = $ds }).data.Count }
   ```

   POSIX:

   ```bash
   for ds in POSTGRES_SUPABASE MONGODB; do curl -s -H "X-Datastore-Mode: $ds" http://localhost:5173/api/v2/catalogs | head -c 120; echo; done
   ```

   Cada almacén debe responder `"status":"success"` con los siete catálogos sembrados. Haga lo mismo con `/api/v2/market/providers` (7 proveedores en PostgreSQL y 9 en MongoDB) y, directamente contra el API, con `http://127.0.0.1:3000/api/v2/catalogs`.
4. Con Supabase remoto, compruebe también PostgREST directamente (sustituya `<ref>` y use su clave de servicio desde una variable de su terminal, sin escribirla en archivos):

   ```bash
   curl -s -o /dev/null -w "%{http_code}\n" -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" "https://<ref>.supabase.co/rest/v1/catalogs?select=key&limit=1"   # 200
   curl -s -o /dev/null -w "%{http_code}\n" "https://<ref>.supabase.co/rest/v1/catalogs?select=key&limit=1"                                                  # 401 sin clave
   ```

   Con la clave pública (`anon`) la respuesta es `permission denied`.
5. Si falta alguna variable obligatoria del perfil, el API termina con `CONFIG_INVALID` y la lista de **nombres** de variables; `npm run dev` lo muestra y detiene la interfaz.

## Interpretación de errores frecuentes

| Mensaje | Qué hacer |
|---|---|
| `MISSING_CREDENTIALS` | La variable indicada con `--url-env`/`--uri-env` no existe en el shell |
| `INVALID_TARGET` | Cadena rechazada (opciones no permitidas, falta `--database` en MongoDB, destino remoto sin `--allow-remote`, TLS o `sslmode` insuficientes) |
| `CONNECTION_FAILED` | Red, lista de acceso, credenciales o TLS; el mensaje no imprime contraseñas |
| `NOT_DISPOSABLE` | Intento de escribir en un destino **local** que no es un sandbox desechable (solo bases `inst_`, `ci_`, `api_`, `dep_`, `mig_` con el marcador de prueba) |
| `INCOMPATIBLE_TARGET` | Objetos previos, registro histórico, versión futura o checksum distinto |
| `RESUME_REQUIRED` | Hay una instalación parcial: use `resume` |
| «Confirmacion de destino incorrecta» (scripts) | El script indica el texto exacto que debe escribir; no se modificó nada |
| «El destino ya tiene un registro de instalacion» (scripts) | La base ya está instalada; no se modificó nada. Use `db:verify` o `db:status` |
| Puerto ocupado al arrancar | Libere el puerto o use `--ui-port`; si cambia `PORT`, defina `SIXSEVEN_API_PROXY` **solo** en `projects/frontend/options-ui/.env` (nunca exportada en el shell) |

## Recuperación

- **Instalación parcial** (corte durante la instalación): `plan` informa `PARTIAL`. Complete solo lo pendiente con `resume` y la huella del plan:

  ```bash
  npm run db:resume -- --store mongo --uri-env INSTALL_MONGO_URI --database sixseven --allow-remote --write --confirm-target HUELLA
  ```

- **Bloqueo huérfano de MongoDB:** si un instalador murió dejando su bloqueo, `resume` se rechaza con `LOCK_ACTIVE` mientras el bloqueo muestre actividad en los últimos 60 s. Compruebe antes que el proceso ya no existe y, solo entonces, libere el bloqueo con el `runId` que informa la CLI: `… resume … --write --confirm-target HUELLA --release-stale-lock RUN_ID`. El `runId` solo identifica el bloqueo; no demuestra que la ejecución terminó. Solo se libera con el destino reconocido y parcial.
- **`SEEDS_MISSING`:** si antes de cerrar la instalación falta una semilla requerida, el instalador se detiene **sin restaurarla ni declarar COMPLETE**. El instalador no resiembra: corrija el dato en la base o use una base nueva.
- **Cambios del operador:** un proveedor deshabilitado, una preferencia cambiada o un catálogo editado después de instalar se conservan; `verify` los informa como cambios del operador y no como error, y diagnostica sin reparar lo que falte.

## Prueba local con contenedores

Este ensayo sustituye a Supabase y Atlas por contenedores en `127.0.0.1` para seguir ambos caminos sin servicios remotos. **Se ejecutó completo** (instalación, verificación, `npm run dev` y comprobaciones) en Windows con Docker. Distinga bien qué es una adaptación local y qué es el procedimiento remoto, que **no** se ha verificado:

| Paso | Con Supabase y Atlas (remoto; salvo lo indicado como no verificado) | Con contenedores (local, verificado) |
|---|---|---|
| Servicios | Proyecto de Supabase y clúster de Atlas; acceso de red por IP | PostgreSQL 17, MongoDB 8 y PostgREST en Docker; base `api_…`/`inst_…` más un marcador de sandbox (solo el instalador) |
| Administrativas | Rol `postgres` del proyecto y usuario de Atlas; `--allow-remote`, `sslmode=verify-full`, TLS | Superusuario del contenedor; **sin** `--allow-remote` ni TLS (destino en bucle local) |
| Ejecución | Rol `LOGIN`/`BYPASSRLS` creado por usted (en Supabase, verificado) y usuario `readWrite` en Atlas | Mismos comandos `CREATE ROLE` y `createUser` sobre los contenedores |
| Instalador | Idéntico, con `--allow-remote` | Idéntico, sin `--allow-remote` |
| `.env` | `SUPABASE_URL=https://<ref>.supabase.co` y clave `service_role` del proyecto | `SUPABASE_URL=http://127.0.0.1:<puerto>` (PostgREST local) y una clave JWT firmada con el secreto de ese PostgREST |

El **instalador** solo escribe en destinos locales que cumplan **todo** esto: servidor en bucle local, base con nombre que empiece por `inst_`, `ci_`, `api_`, `dep_` o `mig_`, y el marcador de sandbox (una base `sixseven_local_sandbox` en PostgreSQL; una colección `marker` en la base `sixseven_local_sandbox` de MongoDB), creados por usted. Los scripts directos no usan marcador: se protegen con la confirmación del destino. Los roles `anon`, `authenticated` y `service_role` deben existir antes de instalar (en Supabase los aporta el servicio; ni el instalador ni los scripts los crean).

Preparación de ejemplo (contraseñas de prueba, solo local; Docker en `127.0.0.1`):

```bash
docker network create sixseven-ens
docker run -d --name sixseven-ens-pg --network sixseven-ens -e POSTGRES_PASSWORD=<clave-admin> -p 127.0.0.1:56470:5432 postgres:17
docker run -d --name sixseven-ens-mongo -e MONGO_INITDB_ROOT_USERNAME=root -e MONGO_INITDB_ROOT_PASSWORD=<clave-root> -p 127.0.0.1:57170:27017 mongo:8.0.17
# marcadores y roles (espere a que ambos contenedores acepten conexiones)
docker exec sixseven-ens-pg psql -U postgres -c "CREATE DATABASE sixseven_local_sandbox" -c "CREATE DATABASE api_ens"
docker exec sixseven-ens-pg psql -U postgres -d api_ens -c "CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS; CREATE ROLE authenticator LOGIN NOINHERIT PASSWORD '<clave-authenticator>'; GRANT anon, authenticated, service_role TO authenticator; GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;"
docker exec sixseven-ens-mongo mongosh --quiet -u root -p <clave-root> --authenticationDatabase admin --eval 'db.getSiblingDB("sixseven_local_sandbox").createCollection("marker")'
```

Con eso, el instalador usa `postgres://postgres:<clave-admin>@127.0.0.1:56470/api_ens` y `mongodb://root:<clave-root>@127.0.0.1:57170/?authSource=admin&directConnection=true`; la base de Mongo es `inst_ens` (`--database inst_ens`). Se crea `sixseven_app` en ambos motores (en Mongo, `db.getSiblingDB("inst_ens").createUser({user:"sixseven_app",pwd:"<clave>",roles:[{role:"readWrite",db:"inst_ens"}]})`, con la cadena `…/inst_ens?authSource=inst_ens&directConnection=true`). **Después de instalar**, inicie PostgREST apuntando a `api_ens` con el rol `authenticator`, `PGRST_DB_SCHEMAS=public`, `PGRST_DB_ANON_ROLE=anon` y un `PGRST_JWT_SECRET` de al menos 32 caracteres, y espere unos segundos: responde 503 hasta cargar el esquema. La clave `service_role` local es un JWT HS256 con `{"role":"service_role"}` firmado con ese secreto.

Para probar el **Camino B** en local, use una base de PostgreSQL y un nombre de base de MongoDB nuevos con los mismos roles y ejecute los scripts: `docker exec -i sixseven-ens-pg psql -U postgres -v ON_ERROR_STOP=1 -d <base> < database/direct/sixseven-postgres.sql` (con la línea de confirmación editada), y para MongoDB copie el script editado al contenedor (`docker cp`) y ejecútelo con `mongosh --file`.

Resultados observados con el Camino A (clon independiente de la entrega): `plan` informa `EMPTY` y una huella de 16 caracteres; `install` ejecuta `schema` y `seeds` en PostgreSQL y crea 8 colecciones en MongoDB; `verify` con la cuenta de ejecución da **PASS** integral en ambos motores; sin cuenta de ejecución da **PARCIAL** (código 5); un segundo `install` no cambia nada; una confirmación errónea, una variable ausente o la falta de `--database` se rechazan con código 3 sin escribir.

Resultados observados con el Camino B (bases locales nuevas): el script de PostgreSQL y el de MongoDB dejan estructura, índices, validadores, permisos, semillas y registro idénticos a los del instalador; `db:verify` da **PASS** integral, `db:status` informa `COMPLETE` y `db:install` no cambia nada; la confirmación errónea, un destino con objetos ajenos, una segunda ejecución y una comprobación fallida inducida se rechazan sin dejar rastro; una interrupción en MongoDB deja una instalación parcial que `db:resume` completa. Con `F2A_PERSISTENCE` sobre esas bases, `npm run dev -- --ui-port 5177` sirvió la interfaz, la API directa y a través del proxy; ambos almacenes devolvieron los 7 catálogos y sus proveedores (7 en PostgreSQL, 9 en MongoDB) y aceptaron el registro de un usuario; una petición HTTP real a PostgREST local con la clave `service_role` leyó los catálogos y la clave pública (`anon`) fue rechazada; Ctrl+C detuvo el orquestador y liberó los puertos.

## Límites

Esta guía documenta exclusivamente el instalador definitivo y los scripts directos equivalentes. No hay procedimiento de migración desde bases anteriores, ni de respaldo, ni de reversión. Ni el instalador ni los scripts acreditan la seguridad de producción ni el funcionamiento de servicios externos.

**Limitaciones de `npm run dev` (Windows):** la detención usa `taskkill /T /F` (terminación forzada, no ordenada). La limpieza de los descendientes de segundo nivel cuyo proceso padre ya terminó se intenta, pero **no es una garantía absoluta**: tras una interrupción anómala compruebe que los puertos 3000 y 5173 (o el de `--ui-port`) quedaron libres. Detalle en [configuración](docs/configuracion.md). macOS no está verificado.

## Recursos complementarios de instalación

En la siguiente carpeta se encuentran los videos explicativos y los recursos complementarios para la instalación, configuración y utilización de SIXSEVEN.

[Consultar videos y recursos de instalación en Google Drive](https://drive.google.com/drive/folders/1FpWGxiZuISBVVSexnh5fNt4ahuA6rLYx?usp=sharing)

Esta carpeta será un recurso complementario que contendrá los videos explicativos y los scripts directos de instalación.
