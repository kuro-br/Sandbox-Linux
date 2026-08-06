FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive
ENV LANG=C.UTF-8
ENV LC_ALL=C.UTF-8

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    wget \
    git \
    openssh-client \
    jq \
    zip \
    unzip \
    xz-utils \
    file \
    procps \
    sqlite3 \
    python3 \
    python3-pip \
    python3-venv \
    build-essential \
    cmake \
    openjdk-17-jdk-headless \
    golang-go \
    rustc \
    cargo \
    ruby-full \
    php-cli \
    perl \
    lua5.4 \
    && rm -rf /var/lib/apt/lists/*

RUN groupadd --gid 10001 runner \
    && useradd --uid 10001 --gid 10001 --create-home --shell /bin/bash runner \
    && mkdir -p /app /workspace /run/arena-terminal \
    && chown -R runner:runner /workspace /home/runner \
    && chmod 700 /run/arena-terminal

WORKDIR /app

COPY package.json server.js entrypoint.sh ./

RUN chmod 755 /app/entrypoint.sh \
    && chmod 644 /app/server.js /app/package.json

EXPOSE 10000

ENTRYPOINT ["/app/entrypoint.sh"]
