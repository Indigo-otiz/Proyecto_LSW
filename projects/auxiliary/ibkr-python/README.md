# Worker Python de IBKR (puente privado, stdio)

Proceso de un solo uso que habla TWS/IB Gateway vía `ib_async`. Nunca escucha en un puerto; se invoca desde `PythonIbkrReadTransport` por `stdin`/`stdout`.

## Entorno local para el worker

El transporte lanza procesos Python reales. Para que se detecte el ejecutable correcto en vez de resolver un `python3`/alias ambiguo del sistema (p. ej. el alias de Microsoft Store en Windows, que no es un intérprete real), provisionar un entorno virtual en:

```
projects/auxiliary/ibkr-python/.venv
```

```
python -m venv projects/auxiliary/ibkr-python/.venv
projects/auxiliary/ibkr-python/.venv/Scripts/pip install -r projects/auxiliary/ibkr-python/requirements.txt   # Windows
projects/auxiliary/ibkr-python/.venv/bin/pip install -r projects/auxiliary/ibkr-python/requirements.txt       # macOS/Linux
```

`PythonIbkrReadTransport` usa esa ruta absoluta cuando existe (ver `existsSync(VENV)` en `pythonWorkerTransport.ts`), evitando la resolución ambigua. Sin el `.venv` provisionado, el transporte puede fallar por una limitación de entorno, no por un defecto del código. El worker solo se usa con una cuenta PAPER y un TWS/IB Gateway local configurado ([configuración](../../../docs/configuracion.md)).
