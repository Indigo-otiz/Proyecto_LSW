# Preparación directa de las bases (Camino B)

Este documento es **autocontenido**: puede leerse junto a los dos scripts aunque se hayan descargado por separado del repositorio. Los scripts preparan una base **nueva** de cada motor sin instalar las dependencias de npm de SIXSEVEN y producen las mismas estructuras, restricciones, índices, permisos, catálogos, proveedores y preferencias iniciales que el instalador automatizado (Camino A, descrito en `INSTALLATION.md` del repositorio); la aplicación es la misma con cualquiera de los dos caminos.

| Archivo | Motor | Versión del paquete | SHA-256 |
|---|---|---|---|
| `sixseven-postgres.sql` | PostgreSQL (Supabase u otro compatible) | 1.0.0 | `92045c09143833f6fbf8da7054f32871cad6301c509959d0294416145d80a1af` |
| `sixseven-mongodb.js` | MongoDB (Atlas u otro compatible), con `mongosh` | 1.0.0 | `224a20397c4072fd1fb5a4d62d781de054a3bc259db5a7483f79b75d10e1cb6f` |

`SHA256SUMS.txt` y `release.json` repiten estos datos. Si recibió los archivos fuera del repositorio, deben ser de la **misma versión** que esta tabla.

## 1. Compruebe los archivos originales y trabaje sobre una copia

1. Compruebe la suma SHA-256 de los archivos **tal como los descargó**, antes de editar nada:

   ```bash
   sha256sum -c SHA256SUMS.txt
   ```

   En PowerShell: `Get-FileHash sixseven-postgres.sql -Algorithm SHA256` y compare con la tabla. Si no coincide, no lo ejecute.
2. **Copie** el script que va a usar (por ejemplo `sixseven-postgres.mi-proyecto.sql`) y edite **solo la copia** con su destino. Los archivos originales deben quedar intactos para poder volver a comprobarlos.

## 2. Requisitos previos

- Un proyecto de PostgreSQL (por ejemplo [Supabase](https://supabase.com/docs)) y un clúster de MongoDB (por ejemplo [Atlas](https://www.mongodb.com/docs/atlas/)) **creados por usted**, con una base **nueva y vacía** en cada uno. Usted elige cuenta, nombres, región y contraseñas; los nombres de ejemplo de este documento son sustituibles.
- **PostgreSQL:** deben existir los roles `anon`, `authenticated` y `service_role` (Supabase los aporta; el script no crea roles). Una identidad administrativa que pueda crear tablas y esquemas en esa base (en Supabase, el rol `postgres` del proyecto con la contraseña que definió, o una cuenta dedicada con `CREATE` sobre la base y sobre el esquema `public`, descrita en `INSTALLATION.md`).
- **MongoDB:** un usuario de base de datos con los roles `dbAdmin` y `readWrite` **solo sobre la base elegida**, y su dirección IP autorizada en la lista de acceso del proyecto (no `0.0.0.0/0`). Instale [`mongosh`](https://www.mongodb.com/docs/mongodb-shell/install/).
- Las cuentas de **ejecución** de la aplicación (PostgreSQL: rol con `LOGIN`, `BYPASSRLS` y pertenencia a `service_role`; MongoDB: `readWrite` solo sobre la base) se crean aparte; la guía `INSTALLATION.md` del repositorio las describe. Los scripts no crean usuarios ni roles.
- La cadena de conexión se guarda solo en una variable de su terminal; nunca en estos archivos.

## 3. Advertencias de seguridad

- Los scripts son **solo para instalaciones nuevas**. Si el destino ya tiene objetos, una instalación previa o algo ajeno, se detienen con un error **sin modificar nada**. No borran, no sobrescriben y no reparan.
- No contienen credenciales ni datos operativos (usuarios, cuentas de broker, órdenes, posiciones, saldos).
- Mantienen RLS activo sin políticas, sin acceso para `PUBLIC`, `anon` ni `authenticated`, y los permisos mínimos de `service_role`. No desactivan TLS.
- Cada script exige que usted **confirme el destino** editando una línea de la copia. **Esa confirmación no identifica por sí sola el proyecto remoto** (ver el paso de PostgreSQL).

## 4. PostgreSQL: `sixseven-postgres.sql`

1. **Identifique el proyecto.** En el panel de Supabase compruebe el nombre y la referencia del proyecto seleccionado (aparecen en la barra superior y en la dirección de la página). El editor SQL de ese proyecto, o la cadena de conexión de `psql`, es el destino. **Ojo:** en Supabase `current_database()` devuelve `postgres` en **todos** los proyectos, de modo que la línea de confirmación del script solo identifica la base, no el proyecto: verifique el proyecto en el panel inmediatamente antes de ejecutar.
2. Ejecute `SELECT current_database();` en el editor SQL (en Supabase: *SQL Editor* → *New query*) y anote el resultado.
3. En su **copia**, busque la línea `confirmacion constant text := 'CONFIRMO_INSTALAR_SIXSEVEN_1.0.0_EN_<BASE>';` y sustituya `<BASE>` por ese resultado. Si se equivoca, el script lo rechaza y le indica el texto exacto, sin escribir nada.
4. Ejecute **todo** el archivo de una vez: pegue el contenido de la copia en el editor SQL y pulse *Run*, o con `psql` (la cadena viene de una variable de su terminal):

   ```bash
   psql "$INSTALL_PG_URL" -v ON_ERROR_STOP=1 -f sixseven-postgres.mi-proyecto.sql
   ```

   Ejecútelo desde la carpeta donde está la copia. En PowerShell, defina antes `$env:INSTALL_PG_URL = '<su cadena>'` y escriba `$env:INSTALL_PG_URL` en lugar de `"$INSTALL_PG_URL"`.

   Con Supabase y `sslmode=verify-full`, `psql` necesita el certificado raíz del proyecto (*Project Settings* → *Database* → *SSL Configuration* → *Download certificate*) mediante `sslrootcert=/ruta/al/certificado.crt` en la cadena o la variable `PGSSLROOTCERT`. La variable `NODE_EXTRA_CA_CERTS` es solo de Node.js (el instalador y la aplicación), no de `psql`.

   **Qué se comprobó:** el script se ejecutó contra un proyecto real de Supabase con un **cliente PostgreSQL** (una petición con TLS `verify-full`) y en PostgreSQL local con `psql`. Pegarlo en el **editor SQL del panel** de Supabase **no se ha verificado**.

5. El resultado final debe mostrar `1.0.0 | COMPLETE`. Todo ocurre en una transacción: si algo falla, no queda nada a medias.
6. Comprobación opcional con SQL:

   ```sql
   SELECT version, phase FROM sixseven_installation.schema_migrations;   -- 1.0.0, COMPLETE
   SELECT (SELECT count(*) FROM public.catalogs) AS catalogos, (SELECT count(*) FROM public.f2a_market_data_providers) AS proveedores, (SELECT count(*) FROM public.f2a_users) AS usuarios;   -- 7, 7, 0
   ```

Una segunda ejecución sobre la misma base se rechaza («El destino ya tiene un registro de instalación») sin cambiar nada.

## 5. MongoDB: `sixseven-mongodb.js`

1. Elija el nombre de su base nueva (ejemplo: `mi_base`; es sustituible) y úselo igual en todo: este script, la variable `MONGODB_DATABASE` de la aplicación, la ruta de las cadenas de conexión y los permisos de las cuentas. No hace falta crear la base ni sus colecciones antes: el script las crea.
2. En su **copia** del script, edite las dos constantes del principio: `DATABASE_NAME` con el nombre de su base y `CONFIRMACION` con `CONFIRMO_INSTALAR_SIXSEVEN_1.0.0_EN_` seguido del mismo nombre. Si no coinciden, se rechaza sin escribir.
3. Conéctese y ejecute la copia; la cadena de conexión viene de una variable de su terminal:

   ```bash
   mongosh "$INSTALL_MONGO_URI" --file sixseven-mongodb.mi-base.js
   ```

   En PowerShell, defina antes `$env:INSTALL_MONGO_URI = '<su cadena>'` y escriba `$env:INSTALL_MONGO_URI` en lugar de `"$INSTALL_MONGO_URI"`.

4. Debe imprimir `SIXSEVEN 1.0.0: instalacion COMPLETE en la base <su base> (8 colecciones de aplicacion).`
5. Comprobación opcional con `mongosh`:

   ```javascript
   use mi_base   // el nombre que eligió
   db.sixseven_schema_migrations.find({}, { phase: 1 })   // una fila con phase: 'COMPLETE'
   db.catalogs.countDocuments({})                          // 7
   db.users.countDocuments({})                             // 0
   ```

Si el proceso se interrumpe, queda una instalación **parcial** (nunca marcada COMPLETE) que el instalador (`npm run db:resume`) reconoce y completa. El script renueva la marca de actividad de su bloqueo en cada paso; si el proceso muere sin liberarlo, el instalador lo rechaza mientras haya actividad en los últimos 60 s y solo permite liberarlo de forma explícita después. Si el proceso muere en la ventana de milisegundos entre crear el registro y escribir la versión, el instalador rechaza ese destino (bloqueo ajeno) sin escribir: use una base nueva. Una segunda ejecución sobre una base ya instalada se rechaza sin cambiar nada.

## 6. Verificación con el instalador (opcional)

Con el repositorio y `npm ci` puede comprobar cualquiera de las dos bases con `npm run db:verify` y `npm run db:status` exactamente igual que si las hubiera instalado el Camino A; `npm run db:install` sobre una base preparada con estos scripts no cambia nada. Los comandos y variables están en `INSTALLATION.md`.

## 7. Siguiente paso

Con ambas bases preparadas, configure `F2A_PERSISTENCE` en el `.env` de la aplicación y ejecute `npm run dev` como indica `INSTALLATION.md` (paso 5, «Configurar el archivo .env»).

## 8. Mantenimiento de estos archivos

Se generan desde `database/` (esquema, semillas y manifiesto) con `node scripts/direct-scripts/generate.mjs --write`; `--check` falla si difieren del paquete canónico y una prueba automática lo exige. No se editan a mano: personalice siempre una copia.
