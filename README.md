# WispTerm — Terminal Linux via API para Wispbyte

Servidor de terminal 100% em **Node.js puro (zero dependências)** para rodar na
[Wispbyte](https://wispbyte.com) (painel Pterodactyl, plano free incluso).

Você envia um comando HTTP e o servidor executa no container da Wispbyte —
**qualquer comando, qualquer linguagem, sem limitações artificiais**:

- ❌ sem rate limit
- ❌ sem teto de saída (output ilimitado)
- ❌ sem timeout padrão (só se você pedir)
- ❌ sem limite de concorrência
- ✅ único limite: o que a própria infra da Wispbyte impõe (RAM 512 MB no free,
  CPU, disco ~1 GB) e a ausência de root — tudo roda como o usuário do container

> ⚠️ Segurança: por padrão o serviço fica **aberto** (sem senha), pois é de uso
> pessoal. Ele fica exposto na internet — se a URL vazar, qualquer pessoa pode
> rodar comandos no seu container. Recomendo **fortemente** definir a env
> `TOKEN` no painel (veja a seção Autenticação).

---

## Por que Node.js?

- **1 arquivo, zero dependências** — só o `node:http` nativo. Idle em ~20 MB de
  RAM (o free da Wispbyte tem 512 MB).
- Streaming nativo de output via HTTP chunked (NDJSON).
- Spawn de processos com controle de grupo (mata o comando **e os filhos dele**).
- Roda em qualquer imagem Node da Wispbyte, sem build, sem `npm install`.

## Arquivos

| Arquivo | Descrição |
|---|---|
| `server.js` | O servidor inteiro (único arquivo de código) |
| `package.json` | Metadados + `npm start` → `node server.js` |
| `install-runtimes.sh` | Instala linguagens extras **sem root** (Python, Deno, Bun, Go, Rust, Java, PHP, Lua) |
| `README.md` | Este guia |

---

## Deploy na Wispbyte — passo a passo

1. Crie uma conta em **https://wispbyte.com/client** (pode ser pelo Discord/Google/GitHub).
2. Vá em **Create Server** → nome e descrição → plano **Free**.
3. Imagem Docker: escolha **Node.js** (a mais leve para este projeto).
4. Suba os arquivos:
   - **Opção A (GitHub):** se a Wispbyte liberar integração GitHub no seu plano,
     clone o repositório no painel (abas Files/Startup).
   - **Opção B (upload):** aba **Files** → envie `server.js`, `package.json`,
     `README.md` e `install-runtimes.sh` (ou um `.zip` e extraia no file manager).
5. Aba **Startup**:
   - Startup Command: `node server.js`
   - Env vars (opcional): `PORT=3000` (se o painel pedir uma porta fixa, use a
     que ele mostrar na aba Network) e `TOKEN=` (recomendado, mínimo 16 chars).
6. Clique em **Start** e veja o log no **Console**:
   ```
   [wispterm] v1.0.0 ouvindo em http://0.0.0.0:3000
   ```
7. Descubra o endereço público do serviço:
   - Na aba **Network** do painel aparece o par **IP:porta** da sua alocação
     (ex.: `203.0.113.10:3000`). É essa a sua **Base URL**.
   - Se o plano tiver **Subdomains (beta)**, você pode apontar um subdomínio
     para o servidor (ex.: `https://wispterm.sua-coisa.wispbyte.io`).
   - Se o plano free não expuser porta pública, é preciso um plano premium
     (na dúvida, abra um ticket no Discord deles).
8. Teste no navegador: `http://IP:PORTA/health` → deve responder
   `{"ok":true,"service":"wispterm",...}`.

---

## API — passo a passo

**Base URL** = `http://IP:PORTA` (ou o subdomínio que você configurou).
Todos os exemplos abaixo usam `curl`, mas funciona com qualquer cliente HTTP.

### 1. Saúde do serviço

```bash
curl http://IP:PORTA/health
```
```json
{"ok":true,"service":"wispterm","version":"1.0.0","pid":123,"uptimeSec":42,"running":0,"node":"v22.0.0","port":3000}
```

### 2. Informações + linguagens disponíveis

```bash
curl http://IP:PORTA/info
```
Mostra o PATH usado, o estado do token e `languages` — mapa de
`node`, `python3`, `go`, `java`, `php`, `rustc`, `lua`… indicando o que está
instalado no container. Use isso para saber o que você pode chamar.

### 3. Executar um comando — modo streaming (recomendado)

```bash
curl -N -X POST http://IP:PORTA/run \
  -H 'Content-Type: application/json' \
  -d '{"command":"echo oi && uname -a && node -v"}'
```
Resposta: **NDJSON transmitido ao vivo** (cada linha é um JSON):
```jsonl
{"t":"out","d":"oi\n"}
{"t":"out","d":"Linux container 6.8.0 ...\n"}
{"t":"out","d":"v22.0.0\n"}
{"t":"exit","code":0,"signal":null,"durationMs":87}
```
Tipos de linha:
| `t` | significado |
|---|---|
| `"out"` | linha de stdout (`d` = texto) |
| `"err"` | linha de stderr (`d` = texto) |
| `"exit"` | fim da execução (`code`, `signal`, `durationMs`) |
| `"error"` | erro do servidor (ex.: timeout estourado) |

### 4. Executar um comando — modo texto simples

```bash
curl -X POST http://IP:PORTA/run?raw=1 \
  -H 'Content-Type: application/json' \
  -d '{"command":"ls -la"}'
```
A resposta é o texto puro (stdout+stderr juntos). O código de saída vem em
headers:
- `X-Exit-Code: 0` (ou `2`, `127`, `signal:SIGKILL`…)
- `X-Duration-Ms: 1234`

### 5. Teste rápido no navegador

Abra direto no navegador (sempre modo texto):
```
http://IP:PORTA/run?cmd=echo%20oi&raw=1
```
Use `&cwd=/caminho` para mudar de diretório.

### 6. Campos do JSON em `POST /run`

| campo | tipo | padrão | descrição |
|---|---|---|---|
| `command` | string | **obrigatório** | o comando (executado com `bash -lc`) |
| `cwd` | string | seu home | diretório de trabalho (relativo ao home ou absoluto) |
| `env` | objeto | `{}` | variáveis de ambiente extras para o comando |
| `input` | string | `""` | texto enviado ao stdin do processo |
| `timeout` | número | sem limite | ms máx. de execução; estourou = mata o processo |
| `detach` | bool | `false` | se `true`, o processo continua mesmo se o cliente desconectar |
| `shell` | string | `"bash"` | shell usado (`bash` ou `sh`; compatível com bash) |

Exemplo completo:
```bash
curl -N -X POST http://IP:PORTA/run \
  -H 'Content-Type: application/json' \
  -d '{
    "command": "echo $SAUDACAO; cat; pwd",
    "cwd": "projetos",
    "env": {"SAUDACAO": "olá"},
    "input": "texto via stdin\n",
    "timeout": 30000
  }'
```

### 7. Códigos de saída e erros comuns

- `0` → sucesso
- `127` → comando não encontrado (`command not found`)
- `1`/`2`/… → erro do próprio comando (igual a rodar no terminal)
- `signal:SIGKILL` → foi morto (timeout, disconnect, shutdown do serviço)
- HTTP `401` → token errado/ausente (se você ativou `TOKEN`)
- HTTP `400` → JSON inválido ou sem `command`

### 8. Autenticação (opcional, recomendado)

Defina a env `TOKEN` no painel (Startup → Environment) e reinicie o serviço.
Depois é só mandar o header em **todas** as chamadas:

```bash
curl -N -X POST http://IP:PORTA/run \
  -H 'Authorization: Bearer SEU_TOKEN' \
  -H 'Content-Type: application/json' \
  -d '{"command":"whoami"}'
```

### 9. Exemplos em outras linguagens

**JavaScript (fetch, streaming):**
```js
const res = await fetch("http://IP:PORTA/run", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ command: "node -v && python3 --version" }),
});
const reader = res.body.getReader();
const dec = new TextDecoder();
while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  for (const line of dec.decode(value).split("\n").filter(Boolean)) {
    const m = JSON.parse(line);
    if (m.t === "out" || m.t === "err") process.stdout.write(m.d);
    if (m.t === "exit") console.log("\nexit:", m.code);
  }
}
```

**Python (urllib, sem instalar nada):**
```python
import json, urllib.request

req = urllib.request.Request(
    "http://IP:PORTA/run?raw=1",
    data=json.dumps({"command": "python3 -c 'print(6*7)'"}).encode(),
    headers={"Content-Type": "application/json"},
)
with urllib.request.urlopen(req) as r:
    print(r.read().decode(), end="")
    print("exit:", r.headers["X-Exit-Code"])
```

---

## "Qualquer linguagem" — instalando runtimes SEM root

A imagem Node da Wispbyte já traz Node/npm. O resto depende do que está na
imagem (confira em `GET /info`). Para instalar outras linguagens **sem root**
(no seu home, sem `apt`/`sudo`), use o script incluso:

```bash
./install-runtimes.sh --all                # tudo
./install-runtimes.sh python go rust       # só o que você precisa
./install-runtimes.sh java php lua deno bun
```

O que cada um instala e como:

| Linguagem | Como instala | Fica em |
|---|---|---|
| Python | `uv` + python-build-standalone | `~/.local/bin`, `~/.local/share/uv/python/…/bin` |
| Deno | instalador oficial (binário único) | `~/.deno/bin` |
| Bun | instalador oficial (binário único) | `~/.bun/bin` |
| Go | tarball oficial do go.dev | `~/runtimes/go/bin` |
| Rust | rustup oficial (`-y`) | `~/.cargo/bin` |
| Java | Temurin JRE 17 (tarball oficial Adoptium) | `~/runtimes/java/bin` |
| PHP | binário estático oficial (static-php.dev) | `~/runtimes/php` |
| Lua | compilação do fonte (precisa de `make`+`cc`) | `~/runtimes/lua/bin` |

**O servidor adiciona esses diretórios ao PATH automaticamente** — reinicie o
serviço após instalar e confira em `GET /info` → `languages`.

⚠️ O free tem ~1 GB de disco — instale só o que for usar (`df -h ~` para ver).
Qualquer linguagem que tiver um binário Linux para a arquitetura do container
(x86_64/arm64) pode ser instalada manualmente em `~/runtimes/<nome>/bin` que o
servidor já a encontra.

---

## Observações

- **Persistência:** arquivos do home persistem entre restart, mas não há backup
  automático — mantenha cópias no Git.
- **Fair use:** o plano free pede login no painel pelo menos 1×/mês e pode
  arquivar servidores inativos. Respeite a Fair Use Policy da Wispbyte (nada de
  mineração, ataques etc.).
- **Root:** não existe. Comandos que exigem root (ex.: `apt install`) falham —
  use o `install-runtimes.sh` ou baixe binários estáticos no home.
- O `.profile`/`.bashrc` do seu usuário é carregado pelos comandos (`bash -lc`),
  então exports manuais também funcionam.
