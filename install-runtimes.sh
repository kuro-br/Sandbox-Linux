#!/usr/bin/env bash
# =============================================================================
# WispTerm — Instalador de linguagens SEM ROOT
# -----------------------------------------------------------------------------
# Instala runtimes no SEU home (~/runtimes, ~/.deno, ~/.bun, ~/.cargo, ~/.local)
# — nada de apt/sudo. O server.js já adiciona esses diretórios ao PATH de cada
# comando automaticamente, então é só instalar e usar.
#
# Uso:
#   ./install-runtimes.sh --all              # tenta instalar todas
#   ./install-runtimes.sh python go rust     # só as que você quer
#   ./install-runtimes.sh java php lua deno bun
#
# Atenção: o plano free da Wispbyte tem ~1 GB de disco — instale só o que for
# usar. Verifique o espaço com:  df -h ~
# =============================================================================
set -euo pipefail

ARCH="$(uname -m)"
case "$ARCH" in
  x86_64)  GOARCH=amd64; SYSARCH=x86_64;  ADOPTIUM_ARCH=x64 ;;
  aarch64|arm64) GOARCH=arm64; SYSARCH=aarch64; ADOPTIUM_ARCH=aarch64 ;;
  *) echo "Arquitetura não suportada por este script: $ARCH"; exit 1 ;;
esac

mkdir -p "$HOME/runtimes"
cd "$HOME/runtimes"

log()  { printf '\n\033[1;32m[+] %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m[!] %s\033[0m\n' "$*"; }
err()  { printf '\033[1;31m[x] %s\033[0m\n' "$*"; }

have() { command -v "$1" >/dev/null 2>&1; }

# -----------------------------------------------------------------------------
install_python() {
  log "Python (via uv — standalone, sem root)"
  if have python3 && python3 --version >/dev/null 2>&1; then
    warn "python3 já existe: $(python3 --version 2>&1). Nada a fazer."
    return
  fi
  if ! have uv; then
    curl -LsSf https://astral.sh/uv/install.sh | sh
  fi
  export PATH="$HOME/.local/bin:$PATH"
  uv python install 3.12
  warn "Python instalado. Teste: python3 --version"
}

# -----------------------------------------------------------------------------
install_deno() {
  log "Deno (binário único, oficial)"
  if have deno; then warn "deno já existe. Nada a fazer."; return; fi
  curl -fsSL https://deno.land/install.sh | sh
  warn "Deno instalado em ~/.deno/bin. Teste: deno --version"
}

# -----------------------------------------------------------------------------
install_bun() {
  log "Bun (binário único, oficial)"
  if have bun; then warn "bun já existe. Nada a fazer."; return; fi
  curl -fsSL https://bun.sh/install | bash
  warn "Bun instalado em ~/.bun/bin. Teste: bun --version"
}

# -----------------------------------------------------------------------------
install_go() {
  log "Go (tarball oficial — só extrair, não precisa de root)"
  if have go; then warn "go já existe. Nada a fazer."; return; fi
  local URL FILE
  URL="$(curl -fsSL "https://go.dev/dl/?mode=json" | grep -oE '"filename": *"go[0-9.]+\.linux-'"$GOARCH"'\.tar\.gz"' | head -n1 | cut -d'"' -f4)"
  [ -n "$URL" ] || { err "Não consegui achar o tarball do Go"; return 1; }
  FILE="$(basename "$URL")"
  curl -fsSL -o "$FILE" "https://go.dev/dl/$URL"
  rm -rf go
  tar -xzf "$FILE"
  rm -f "$FILE"
  warn "Go instalado em ~/runtimes/go/bin. Teste: go version"
}

# -----------------------------------------------------------------------------
install_rust() {
  log "Rust (rustup — instala em ~/.cargo, sem root)"
  if have cargo && have rustc; then warn "rust já existe. Nada a fazer."; return; fi
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
  warn "Rust instalado em ~/.cargo/bin. Teste: cargo --version"
}

# -----------------------------------------------------------------------------
install_java() {
  log "Java (Temurin JRE 17 — tarball oficial, sem root)"
  if have java; then warn "java já existe. Nada a fazer."; return; fi
  mkdir -p java
  curl -fsSL -o java/jre.tar.gz \
    "https://api.adoptium.net/v3/binary/latest/17/ga/linux/${ADOPTIUM_ARCH}/jre/hotspot/normal/eclipse?project=jdk"
  cd java
  tar -xzf jre.tar.gz --strip-components=1
  rm -f jre.tar.gz
  cd ..
  warn "Java instalado em ~/runtimes/java/bin. Teste: java -version"
}

# -----------------------------------------------------------------------------
install_php() {
  log "PHP (binário estático oficial do static-php.dev)"
  if have php; then warn "php já existe. Nada a fazer."; return; fi
  local URL FILE
  URL="https://dl.static-php.dev/static-php-cli/bulk/$(curl -fsSL --max-time 30 'https://dl.static-php.dev/static-php-cli/bulk/' \
         | grep -oE 'php-[0-9.]+-cli-linux-'"$SYSARCH"'\.tar\.gz' | sort -V | tail -n1)"
  [ -n "$URL" ] && [ "$URL" != "https://dl.static-php.dev/static-php-cli/bulk/" ] \
    || { err "Não achei o build estático do PHP (a URL oficial pode ter mudado)"; return 1; }
  FILE="$(basename "$URL")"
  mkdir -p php
  curl -fsSL -o "php/$FILE" "$URL"
  cd php
  tar -xzf "$FILE"
  rm -f "$FILE"
  chmod +x php 2>/dev/null || true
  cd ..
  warn "PHP instalado em ~/runtimes/php. Teste: php -v"
}

# -----------------------------------------------------------------------------
install_lua() {
  log "Lua (compilação do fonte — precisa de make + cc no container)"
  if have lua || have lua5.4; then warn "lua já existe. Nada a fazer."; return; fi
  if ! have make || ! (have cc || have gcc); then
    err "make/cc não encontrados — a imagem Node da Wispbyte pode não ter build tools."
    err "Compile o Lua em outro lugar e copie o binário para ~/runtimes/lua/bin/."
    return 1
  fi
  local VER="5.4.7"
  curl -fsSL -o lua.tar.gz "https://www.lua.org/ftp/lua-$VER.tar.gz"
  tar -xzf lua.tar.gz
  cd "lua-$VER"
  make linux MYCFLAGS="-fPIC" >/dev/null
  mkdir -p "$HOME/runtimes/lua/bin"
  cp src/lua "$HOME/runtimes/lua/bin/"
  cd ..
  rm -rf "lua-$VER" lua.tar.gz
  warn "Lua instalado em ~/runtimes/lua/bin. Teste: lua -v"
}

# -----------------------------------------------------------------------------
if [ $# -eq 0 ]; then
  echo "Uso: $0 [--all | python deno bun go rust java php lua]"
  exit 1
fi

if [ "$1" = "--all" ]; then
  TARGETS="python deno bun go rust java php lua"
else
  TARGETS="$*"
fi

for t in $TARGETS; do
  case "$t" in
    python) install_python ;;
    deno)   install_deno ;;
    bun)    install_bun ;;
    go)     install_go ;;
    rust)   install_rust ;;
    java)   install_java ;;
    php)    install_php ;;
    lua)    install_lua ;;
    *) warn "Linguagem desconhecida: $t (use: python deno bun go rust java php lua)" ;;
  esac
done

log "Concluído! O servidor adiciona ~/runtimes/*/bin, ~/.deno/bin, ~/.bun/bin,"
log "~/.cargo/bin e ~/.local/bin ao PATH de todo comando — reinicie o serviço"
log "no painel da Wispbyte e confira em:  GET /info  → languages"
