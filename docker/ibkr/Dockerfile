FROM eclipse-temurin:17-jre-focal

# Install wget, unzip, ca-certificates, and dos2unix
RUN apt-get update && apt-get install -y --no-install-recommends \
    wget \
    unzip \
    ca-certificates \
    curl \
    dos2unix \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Download and extract the official Interactive Brokers Client Portal Gateway
RUN wget -q https://download2.interactivebrokers.com/portal/clientportal.gw.zip && \
    unzip -q clientportal.gw.zip -d /app/gateway && \
    rm clientportal.gw.zip

WORKDIR /app/gateway

# Overlay custom configurations and run script
COPY conf.yaml /app/gateway/root/conf.yaml
COPY conf.yaml /app/root/conf.yaml
COPY run.sh /app/gateway/bin/run.sh

# Ensure script is executable and has Unix line endings
RUN dos2unix /app/gateway/bin/run.sh && chmod +x /app/gateway/bin/run.sh

EXPOSE 5000

ENV JAVA_OPTS="-Xmx256m -Xms128m"

CMD ["/bin/bash", "./bin/run.sh"]
