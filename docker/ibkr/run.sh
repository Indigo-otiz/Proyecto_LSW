#!/bin/bash

# Classpath with root (containing conf.yaml) and all runtime jars
export RUNTIME_PATH="root:dist/ibgroup.web.core.iblink.router.clientportal.gw.jar:build/lib/runtime/*"

PORT="${PORT:-5000}"

echo "Starting IBKR Client Portal Gateway on port $PORT..."
echo "Runtime path: $RUNTIME_PATH"

exec java \
  ${JAVA_OPTS:-"-Xmx256m -Xms128m"} \
  -server \
  -Dvertx.disableDnsResolver=true \
  -Djava.net.preferIPv4Stack=true \
  -Dvertx.logger-delegate-factory-class-name=io.vertx.core.logging.SLF4JLogDelegateFactory \
  -Dnologback.statusListenerClass=ch.qos.logback.core.status.OnConsoleStatusListener \
  -Dnolog4j.debug=true \
  -Dnolog4j2.debug=true \
  -cp "${RUNTIME_PATH}" \
  ibgroup.web.core.clientportal.gw.GatewayStart \
  -port "$PORT"
