# Arena Render Linux Terminal

Projeto completo com:

- terminal Linux HTTP pronto para Render;
- contêiner Docker com várias linguagens;
- acesso de saída à internet;
- autenticação obrigatória;
- execução como usuário Linux sem privilégios;
- extensão Chromium Manifest V3;
- configuração da URL pelo popup, sem editar código;
- detecção automática de comandos nas respostas do Arena;
- painel flutuante com `stdout`, `stderr` e status.

## Limite de segurança

A versão não fornece um endpoint público e ilimitado. Mesmo sendo para uso pessoal, um token pode vazar e um serviço sem limites pode ser usado para mineração, ataques, destruição do contêiner ou consumo total dos recursos do Render.

Os limites são generosos e configuráveis, mas possuem tetos internos:

- até 600 segundos por comando;
- até 5 MB de saída;
- até 3 execuções simultâneas;
- comandos executados como usuário `runner`, sem `root`;
- token removido do ambiente dos processos executados.

O próprio plano escolhido no Render também aplica limites de CPU, RAM, tempo e disponibilidade.

## Linguagens e ferramentas incluídas

- Bash e `sh`
- Node.js 22, npm e npx
- Python 3, pip e venv
- C, C++, Make e CMake
- Java 17
- Go
- Rust e Cargo
- Ruby
- PHP
- Perl
- Lua 5.4
- Git, SSH client, curl, wget, jq, zip, unzip, SQLite

"Qualquer linguagem" literalmente não é possível em uma única imagem. Para outra linguagem, acrescente seu pacote ao `Dockerfile`.

## 1. Gere um token NOVO

Não reutilize um token que tenha sido publicado em conversa, imagem, repositório ou log.

Linux/Termux:

```bash
openssl rand -hex 32
```

Node.js:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## 2. Suba no GitHub

Extraia o ZIP e envie todo o conteúdo para um repositório privado ou público no GitHub.

Arquivos principais:

```text
Dockerfile
entrypoint.sh
server.js
package.json
render.yaml
extension/
```

## 3. Faça o deploy no Render

Use o `render.yaml` como Blueprint ou crie um Web Service Docker apontando para o repositório.

Ao configurar as variáveis, defina:

```env
EXECUTOR_TOKEN=SEU_TOKEN_NOVO
```

O `render.yaml` já configura os outros valores.

Depois do deploy, copie a URL semelhante a:

```text
https://arena-render-linux-terminal.onrender.com
```

Teste no navegador:

```text
https://SEU-SERVICO.onrender.com/health
```

Resposta esperada:

```json
{"ok":true,"service":"arena-render-linux-terminal","activeExecutions":0}
```

## 4. Instale a extensão

1. Abra `chrome://extensions`.
2. Ative o modo do desenvolvedor.
3. Clique em **Carregar sem compactação**.
4. Selecione a pasta `extension`.
5. Abra o popup **Arena Render Terminal**.
6. Cole a URL do serviço no Render.
7. Cole o mesmo `EXECUTOR_TOKEN`.
8. Clique em **Conectar e testar**.
9. Autorize o acesso somente ao domínio do seu serviço.
10. Clique em **Copiar prompt para o Arena**.
11. Cole o prompt no modo Direct/Text do Arena.

Não é necessário alterar `manifest.json` nem `background.js`. A permissão para o domínio é concedida dinamicamente.

## 5. Funcionamento

```text
Arena responde com um bloco assinado pela sessão
        ↓
content.js detecta o bloco
        ↓
background.js valida sessão, tamanho e origem
        ↓
POST /v1/execute com Bearer token
        ↓
o comando roda como usuário runner em /workspace
        ↓
a extensão mostra stdout/stderr em um painel no Arena
```

Exemplo de bloco:

```text
<<<ARENA_EXEC:ID_DA_SESSAO>>>
{"id":"teste_node_123456","session":"ID_DA_SESSAO","command":"node --version && python3 --version","cwd":".","timeoutSeconds":60,"env":{}}
<<<END_ARENA_EXEC:ID_DA_SESSAO>>>
```

## Internet

Os comandos têm acesso de saída à internet, portanto podem usar:

```bash
git clone ...
curl ...
wget ...
npm install ...
pip install ...
cargo install ...
go install ...
```

O acesso depende das regras e disponibilidade da infraestrutura do Render e dos serviços externos acessados.

## Arquivos e persistência

O diretório de trabalho é:

```text
/workspace
```

Comandos só podem iniciar com `cwd` dentro desse diretório. Um comando shell ainda consegue navegar pelo sistema de arquivos legível pelo usuário `runner`, mas não tem acesso ao token e não executa como root.

Dados do sistema de arquivos do serviço podem não sobreviver a novos deploys ou substituições da instância. Para projetos importantes, mantenha os arquivos em Git ou configure armazenamento persistente apropriado.

## Alterar limites

Variáveis disponíveis:

```env
DEFAULT_TIMEOUT_SECONDS=120
MAX_TIMEOUT_SECONDS=300
MAX_OUTPUT_BYTES=1000000
MAX_CONCURRENT=1
RATE_LIMIT_PER_MINUTE=30
```

Tetos internos:

```text
MAX_TIMEOUT_SECONDS: 600
MAX_OUTPUT_BYTES: 5000000
MAX_CONCURRENT: 3
RATE_LIMIT_PER_MINUTE: 120
```

Esses tetos existem para impedir que um único comando derrube ou sequestre o serviço.

## Observações

- O token é salvo localmente no perfil do navegador e restringido a contextos confiáveis da extensão.
- O token não é incluído no prompt enviado ao Arena.
- Não publique o token no GitHub.
- Não use o mesmo token em outros serviços.
- Troque imediatamente o token se ele for exposto.
- O detector depende do texto renderizado pelo Arena; mudanças profundas no site podem exigir ajuste futuro do `content.js`.
