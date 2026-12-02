@echo off
setlocal enabledelayedexpansion
title SIXSEVEN - IBKR Client Portal Gateway Local

echo =======================================================
echo    SIXSEVEN - Lanzador Local del Gateway de IBKR
echo =======================================================
echo.

:: 1. Verificar si Java esta instalado
where java >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] No se encontro Java en el sistema.
    echo Por favor instala Java JRE 17 o superior para continuar.
    echo.
    pause
    exit /b 1
)

:: 2. Directorio de instalacion local
set "GW_DIR=%~dp0..\.ibkr-gateway"
if not exist "%GW_DIR%" mkdir "%GW_DIR%"

set "ZIP_FILE=%GW_DIR%\clientportal.gw.zip"
set "BIN_RUN=%GW_DIR%\bin\run.bat"

if not exist "%BIN_RUN%" (
    echo [INFO] Descargando Client Portal Gateway oficial de Interactive Brokers...
    powershell -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; (New-Object System.Net.WebClient).DownloadFile('https://download2.interactivebrokers.com/portal/clientportal.gw.zip', '%ZIP_FILE%')"
    echo [INFO] Extrayendo archivos...
    powershell -Command "Expand-Archive -Path '%ZIP_FILE%' -DestinationPath '%GW_DIR%' -Force"
    if exist "%ZIP_FILE%" del "%ZIP_FILE%"
    echo [OK] Gateway descargado y extraido correctamente.
)

:: 3. Copiar configuracion optimizada
copy /y "%~dp0..\docker\ibkr\conf.yaml" "%GW_DIR%\root\conf.yaml" >nul

:: 4. Lanzar Gateway en segundo plano
echo [INFO] Iniciando IBKR Gateway en http://localhost:5000...
cd /d "%GW_DIR%"

start "IBKR_GATEWAY_PROCESS" /min java -server -Dvertx.disableDnsResolver=true -Djava.net.preferIPv4Stack=true -cp "root;dist/*;build/lib/runtime/*" ibgroup.web.core.clientportal.gw.GatewayStart -port 5000

:: Esperar a que el puerto se abra
timeout /t 3 /nobreak >nul

:: 5. Abrir el navegador automaticamente
echo [INFO] Abriendo navegador en http://localhost:5000...
start "" "http://localhost:5000"

echo.
echo =======================================================
echo  GATEWAY EN EJECUCION: http://localhost:5000
echo.
echo  1. Si tu navegador tiene extensiones activas (ej. Weava),
echo     abre el enlace en una VENTANA DE INCOGNITO para
echo     evitar bloqueos de JavaScript de la pantalla de login.
echo  2. Inicia sesion con tu cuenta Paper de IBKR.
echo  3. Aprueba la notificacion 2FA en tu app IBKR Mobile.
echo  4. Una vez confirmada la sesion, ya puedes operar en SIXSEVEN.
echo.
echo  [*] PRESIONA CUALQUIER TECLA PARA APAGAR EL GATEWAY [*]
echo =======================================================
pause >nul

echo.
echo [INFO] Deteniendo Gateway de IBKR...
taskkill /F /FI "WINDOWTITLE eq IBKR_GATEWAY_PROCESS*" >nul 2>nul
echo [OK] Gateway apagado correctamente.
pause
