# Conector de IBKR (Python)

Programa auxiliar que comunica SIXSEVEN con **Trader Workstation (TWS)** o **IB Gateway** mediante la librería `ib_async`. La aplicación lo ejecuta cuando lo necesita; no abre puertos ni se inicia a mano.

## Instalación

Requiere Python 3.10 o posterior. Desde la raíz del repositorio, cree el entorno virtual en esta carpeta:

```
python -m venv projects/auxiliary/ibkr-python/.venv
projects/auxiliary/ibkr-python/.venv/Scripts/python -m pip install -r projects/auxiliary/ibkr-python/requirements.txt   # Windows
projects/auxiliary/ibkr-python/.venv/bin/python -m pip install -r projects/auxiliary/ibkr-python/requirements.txt       # Linux
```

Si el entorno existe, la aplicación usa su intérprete; si no, usa `python` (Windows) o `python3`. En Windows conviene crear el entorno: el alias de Microsoft Store no es un intérprete de Python.

Solo trabaja con cuentas PAPER. La configuración de TWS y de la cuenta está en la [guía de brokers](../../../docs/guia-brokers-ibkr-webull.md#ibkr-interactive-brokers).
