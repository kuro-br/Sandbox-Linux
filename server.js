#!/usr/bin/env node
/**
 * WispTerm — Terminal Linux via API para Wispbyte (Pterodactyl)
 *
 * Node.js puro, ZERO dependências. Sem rate limit, sem teto de output,
 * sem timeout padrão, sem limite de concorrência. Único limite: o que a
 * própria infraestrutura da Wispbyte impõe (RAM/CPU/disco) e a ausência
 * de root (tudo roda como o usuário do container).
 *
 * Endpoints:
 *   GET  /health                → status simples
 *   GET  /info                  → informações + linguagens disponíveis
 *   POST /run                   → executa comando, STREAMING NDJSON
 *   POST /run?raw=1             → executa comando, espera e devolve texto puro
 *   GET  /run?cmd=...&raw=1     → atalho para teste rápido no navegador
 *
 * Autenticação (opcional): defina a env TOKEN no painel. Se estiver vazia,
 * o serviço fica aberto. Envie:  Authorization: Bearer SEU_TOKEN
 */
import http from "node:http";
import { spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { statSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, isAbsolute } from "node:path";

const HOST = "0.0.0.0";
const PORT = Number(process.env.PORT || process.env.SERVER_PORT || 3000);
const TOKEN = process.env.TOKEN || "";            // opcional (vazio = aberto)
const MAX_BODY_BYTES = Number(process.env.MAX_BODY_MB || 128) * 1024 * 1024; // teto de sanidade do JSON de entrada
const HOME = homedir();
const SERVICE = "wispterm";
const VERSION = "1.0.0";

const children = new Set(); // processos em execução (para shutdown limpo)
const startedAt = Date.now();

/* ------------------------------------------------------------------ */
/* PATH enriquecido: linguagens instaladas SEM root ficam no home      */
/* ------------------------------------------------------------------ */
function isDir(p) {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

function buildPath() {
  const out = [];
  // ~/runtimes/<nome>/bin  (instalado pelo install-runtimes.sh)
  const rt = join(HOME, "runtimes");
  if (isDir(rt)) {
    for (const name of readdirSync(rt)) {
      const b = join(rt, name, "bin");
      if (isDir(b)) out.push(b);
    }
  }
  // diretórios padrão dos instaladores oficiais (instalam no home, sem root)
  for (const p of [
    join(HOME, ".local", "bin"),           // uv, pip --user
    join(HOME, ".deno", "bin"),            // deno
    join(HOME, ".bun", "bin"),             // bun
    join(HOME, ".cargo", "bin"),           // rust/cargo
  ]) if (isDir(p)) out.push(p);
  // pythons gerenciados pelo uv: ~/.local/share/uv/python/<versao>/bin
  const uv = join(HOME, ".local", "share", "uv", "python");
  if (isDir(uv)) {
    for (const v of readdirSync(uv)) {
      const b = join(uv, v, "bin");
      if (isDir(b)) out.push(b);
    }
  }
  return [...out, process.env.PATH || "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"].join(":");
}

/* ------------------------------------------------------------------ */
/* Utilitários HTTP                                                    */
/* ------------------------------------------------------------------ */
function json(res, status, body, headers = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(data),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    ...headers,
  });
  res.end(data);
}

function authorized(req) {
  if (!TOKEN) return true; // sem token configurado = aberto (uso pessoal)
  const h = String(req.headers.authorization || "");
  const given = h.startsWith("Bearer ") ? h.slice(7) : h;
  const a = Buffer.from(given);
  const b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    let settled = false;
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      if (settled) return;
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        settled = true;
        const err = new Error("Corpo da requisição maior que o limite de sanidade");
        err.status = 413;
        rejectBody(err);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!settled) { settled = true; resolveBody(Buffer.concat(chunks).toString("utf8")); }
    });
    req.on("error", (e) => { if (!settled) { settled = true; rejectBody(e); } });
  });
}

function killChild(child) {
  try { process.kill(-child.pid, "SIGKILL"); } // grupo inteiro (nada de órfãos)
  catch { try { child.kill("SIGKILL"); } catch { /* já morreu */ } }
}

/* ------------------------------------------------------------------ */
/* Execução de comandos                                                */
/* ------------------------------------------------------------------ */
function spawnCommand(spec) {
  const { shell = "bash", command } = spec;
  const shellArgs = [shell, "-lc", command];

  // diretório de trabalho: padrão = HOME; cwd relativo resolve contra o HOME
  let cwd = HOME;
  if (spec.cwd) cwd = isAbsolute(spec.cwd) ? spec.cwd : resolve(HOME, spec.cwd);

  const env = {
    PATH: buildPath(),
    HOME,
    USER: "container",
    LOGNAME: "container",
    SHELL: "/bin/bash",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    TERM: "xterm-256color",
    CI: "1",
    ...(spec.env || {}),
  };

  const child = spawn(shellArgs[0] === "bash" ? "/bin/bash" : shellArgs[0], shellArgs.slice(1), {
    cwd,
    env,
    detached: true,   // líder de grupo → matamos o grupo inteiro junto
    stdio: ["pipe", "pipe", "pipe"],
  });

  if (spec.input != null) child.stdin.write(String(spec.input));
  child.stdin.end();

  return { child, cwd, started: Date.now() };
}

/* Resposta em streaming NDJSON: {"t":"out"|"err"|"exit"|"error","d":...} */
function handleRun(req, res, payload, raw) {
  if (typeof payload !== "object" || payload === null || typeof payload.command !== "string" || !payload.command.trim()) {
    return json(res, 400, { ok: false, error: 'Campo "command" (string) é obrigatório' });
  }

  let child, timer = null, exited = false;
  try {
    ({ child } = spawnCommand(payload));
  } catch (e) {
    return json(res, 500, { ok: false, error: `Falha ao iniciar: ${e.message}` });
  }
  children.add(child);

  const send = (obj) => { if (!res.destroyed) res.write(JSON.stringify(obj) + "\n"); };
  const finish = () => {
    if (exited) return;
    exited = true;
    children.delete(child);
    if (timer) clearTimeout(timer);
    if (!res.destroyed) res.end();
  };

  const started = Date.now();

  const rawMode = raw;
  if (rawMode) {
    const outBuf = [];
    child.stdout.on("data", (d) => outBuf.push(d));
    child.stderr.on("data", (d) => outBuf.push(d));
    child.on("error", (e) => { if (!exited) { exited = true; children.delete(child); if (timer) clearTimeout(timer); if (!res.destroyed) res.end(`[erro] ${e.message}\n`); } });
    child.on("close", (code, signal) => {
      if (exited) return;
      exited = true;
      children.delete(child);
      if (timer) clearTimeout(timer);
      if (res.destroyed) return; // cliente foi embora — sem resposta possível
      const body = Buffer.concat(outBuf).toString("utf8");
      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Exit-Code": String(code === null ? (signal ? `signal:${signal}` : "?") : code),
        "X-Duration-Ms": String(Date.now() - started),
        "Access-Control-Allow-Origin": "*",
      });
      res.end(body);
    });
  } else {
    res.writeHead(200, {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
    });
    child.stdout.on("data", (d) => send({ t: "out", d: d.toString("utf8") }));
    child.stderr.on("data", (d) => send({ t: "err", d: d.toString("utf8") }));
    child.on("error", (e) => send({ t: "error", message: e.message }));
    child.on("close", (code, signal) => {
      if (exited) return;
      exited = true;
      children.delete(child);
      if (timer) clearTimeout(timer);
      send({ t: "exit", code, signal, durationMs: Date.now() - started });
      res.end();
    });
  }

  // timeout opcional (0 ou ausente = sem limite)
  if (payload.timeout && Number(payload.timeout) > 0) {
    timer = setTimeout(() => {
      if (!rawMode) send({ t: "error", message: `timeout de ${payload.timeout}ms excedido — processo morto` });
      killChild(child);
    }, Number(payload.timeout));
  }

  // se o cliente desconectar, mata o processo (a menos que detach:true)
  res.on("close", () => {
    if (!payload.detach && !exited) killChild(child);
  });
}

/* ------------------------------------------------------------------ */
/* Informações                                                         */
/* ------------------------------------------------------------------ */
const BINARIES = [
  "node", "npm", "npx", "bun", "deno", "python3", "python", "pip3", "uv",
  "go", "rustc", "cargo", "java", "javac", "gcc", "g++", "clang", "make",
  "cmake", "ruby", "php", "lua", "perl", "git", "curl", "wget", "sqlite3",
  "ffmpeg", "htop", "zip", "unzip", "jq",
];

function scanBinaries() {
  const pathDirs = buildPath().split(":");
  const found = {};
  for (const name of BINARIES) {
    found[name] = pathDirs.some((d) => isDir(d) && (() => { try { return statSync(join(d, name)).isFile(); } catch { return false; } })());
  }
  return found;
}

/* ------------------------------------------------------------------ */
/* Servidor                                                            */
/* ------------------------------------------------------------------ */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    });
    return res.end();
  }

  if (!authorized(req)) return json(res, 401, { ok: false, error: "UNAUTHORIZED" });

  if (req.method === "GET" && url.pathname === "/health") {
    return json(res, 200, {
      ok: true, service: SERVICE, version: VERSION, pid: process.pid,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      running: children.size, node: process.version, port: PORT,
    });
  }

  if (req.method === "GET" && url.pathname === "/info") {
    return json(res, 200, {
      ok: true, service: SERVICE, version: VERSION, port: PORT,
      home: HOME, tokenEnabled: !!TOKEN, pid: process.pid,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      running: children.size,
      limits: { rateLimit: null, maxOutputBytes: null, maxTimeoutMs: null, maxConcurrent: null, bodyMaxBytes: MAX_BODY_BYTES },
      path: buildPath(),
      languages: scanBinaries(),
    });
  }

  if (url.pathname === "/run") {
    if (req.method === "GET") {
      const cmd = url.searchParams.get("cmd");
      if (!cmd) return json(res, 400, { ok: false, error: "Faltou ?cmd=..." });
      const payload = { command: cmd };
      const cwd = url.searchParams.get("cwd");
      if (cwd) payload.cwd = cwd;
      return handleRun(req, res, payload, true);
    }
    if (req.method === "POST") {
      let body;
      try { body = await readBody(req); }
      catch (e) { return json(res, e.status || 400, { ok: false, error: e.message }); }
      let payload;
      try { payload = body.trim() ? JSON.parse(body) : {}; }
      catch { return json(res, 400, { ok: false, error: "JSON inválido no corpo" }); }
      const raw = url.searchParams.get("raw") === "1" || String(req.headers.accept || "").includes("text/plain");
      return handleRun(req, res, payload, raw);
    }
    return json(res, 405, { ok: false, error: "Método não permitido" });
  }

  if (req.method === "GET" && url.pathname === "/") {
    return json(res, 200, {
      ok: true, service: SERVICE, version: VERSION, message: "Terminal Linux via API para Wispbyte",
      endpoints: {
        "GET /health": "status",
        "GET /info": "info + linguagens disponíveis",
        "POST /run": '{"command":"ls -la"} — streaming NDJSON',
        "POST /run?raw=1": "mesmo, mas espera e devolve texto puro",
        "GET /run?cmd=...": "atalho para teste rápido no navegador",
      },
      docs: "Veja o README.md do repositório para o passo a passo completo",
    });
  }

  return json(res, 404, { ok: false, error: "Não encontrado" });
});

server.listen(PORT, HOST, () => {
  console.log(`[${SERVICE}] v${VERSION} ouvindo em http://${HOST}:${PORT}`);
  console.log(`[${SERVICE}] TOKEN: ${TOKEN ? "ativado (Authorization: Bearer <token>)" : "desativado (serviço aberto)"}`);
  console.log(`[${SERVICE}] PATH: ${buildPath()}`);
});

server.on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    console.error(`[${SERVICE}] ERRO: porta ${PORT} já está em uso. Defina a env PORT no painel da Wispbyte.`);
    process.exit(1);
  }
  throw e;
});

// Shutdown limpo: mata todos os comandos em execução
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, () => {
    console.log(`[${SERVICE}] recebido ${sig}, matando ${children.size} processo(s)...`);
    for (const c of children) killChild(c);
    process.exit(0);
  });
}
