import http from "node:http";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { timingSafeEqual } from "node:crypto";

const HOST = "0.0.0.0";
const PORT = Number(process.env.PORT || 10000);
const TOKEN_FILE = "/run/arena-terminal/executor-token";
const WORKSPACE = "/workspace";
const RUNNER_UID = Number(process.env.RUNNER_UID || 10001);
const RUNNER_GID = Number(process.env.RUNNER_GID || 10001);

const BODY_LIMIT_BYTES = 64 * 1024;
const COMMAND_LIMIT_CHARS = 20_000;
const OUTPUT_LIMIT_BYTES = Math.min(
  Number(process.env.MAX_OUTPUT_BYTES || 1_000_000),
  5_000_000
);
const DEFAULT_TIMEOUT_SECONDS = Math.min(
  Number(process.env.DEFAULT_TIMEOUT_SECONDS || 120),
  600
);
const MAX_TIMEOUT_SECONDS = Math.min(
  Number(process.env.MAX_TIMEOUT_SECONDS || 300),
  600
);
const MAX_CONCURRENT = Math.min(
  Math.max(Number(process.env.MAX_CONCURRENT || 1), 1),
  3
);
const RATE_LIMIT_PER_MINUTE = Math.min(
  Math.max(Number(process.env.RATE_LIMIT_PER_MINUTE || 30), 5),
  120
);

const expectedToken = readFileSync(TOKEN_FILE, "utf8").trim();
const activeExecutions = new Map();
const completedIds = new Map();
const requestCounters = new Map();

const SAFE_BASE_ENV = Object.freeze({
  PATH: [
    "/home/runner/.local/bin",
    "/home/runner/.cargo/bin",
    "/usr/local/sbin",
    "/usr/local/bin",
    "/usr/sbin",
    "/usr/bin",
    "/sbin",
    "/bin"
  ].join(":"),
  HOME: "/home/runner",
  USER: "runner",
  LOGNAME: "runner",
  SHELL: "/bin/bash",
  LANG: "C.UTF-8",
  LC_ALL: "C.UTF-8",
  TERM: "xterm-256color",
  WORKSPACE,
  CI: "1",
  FORCE_COLOR: "0"
});

function json(response, statusCode, body, extraHeaders = {}) {
  const data = JSON.stringify(body);

  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(data),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Arena-Bridge",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    ...extraHeaders
  });

  response.end(data);
}

function bearerToken(request) {
  const authorization = request.headers.authorization || "";
  return authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : "";
}

function tokenMatches(received) {
  const receivedBuffer = Buffer.from(received);
  const expectedBuffer = Buffer.from(expectedToken);

  return (
    receivedBuffer.length === expectedBuffer.length &&
    timingSafeEqual(receivedBuffer, expectedBuffer)
  );
}

function requireAuth(request, response) {
  if (
    request.headers["x-arena-bridge"] !== "1" ||
    !tokenMatches(bearerToken(request))
  ) {
    json(response, 401, { ok: false, error: "UNAUTHORIZED" });
    return false;
  }

  return true;
}

function clientKey(request) {
  const forwarded = String(request.headers["x-forwarded-for"] || "");
  return forwarded.split(",")[0].trim() || request.socket.remoteAddress || "unknown";
}

function checkRateLimit(request) {
  const key = clientKey(request);
  const minute = Math.floor(Date.now() / 60_000);
  const current = requestCounters.get(key);

  if (!current || current.minute !== minute) {
    requestCounters.set(key, { minute, count: 1 });
    return true;
  }

  current.count += 1;
  return current.count <= RATE_LIMIT_PER_MINUTE;
}

async function readJson(request) {
  const chunks = [];
  let total = 0;

  for await (const chunk of request) {
    total += chunk.length;

    if (total > BODY_LIMIT_BYTES) {
      throw new Error("BODY_TOO_LARGE");
    }

    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString("utf8");

  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("INVALID_JSON");
  }
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateEnvironment(value) {
  if (value === undefined) return {};

  if (!isPlainObject(value)) {
    throw new Error("INVALID_ENV");
  }

  const entries = Object.entries(value);
  if (entries.length > 40) {
    throw new Error("TOO_MANY_ENV_VARS");
  }

  const result = {};

  for (const [key, rawValue] of entries) {
    if (!/^[A-Z_][A-Z0-9_]{0,63}$/i.test(key)) {
      throw new Error("INVALID_ENV_NAME");
    }

    if (/(TOKEN|SECRET|PASSWORD|COOKIE|AUTH|CREDENTIAL|PRIVATE_KEY)/i.test(key)) {
      throw new Error("SENSITIVE_ENV_NAME_BLOCKED");
    }

    if (typeof rawValue !== "string" || rawValue.length > 4_000) {
      throw new Error("INVALID_ENV_VALUE");
    }

    result[key] = rawValue;
  }

  return result;
}

function validateRequest(body) {
  if (!isPlainObject(body)) throw new Error("INVALID_PAYLOAD");

  if (
    typeof body.id !== "string" ||
    !/^[A-Za-z0-9_-]{8,100}$/.test(body.id)
  ) {
    throw new Error("INVALID_ID");
  }

  if (
    typeof body.command !== "string" ||
    body.command.trim().length === 0 ||
    body.command.length > COMMAND_LIMIT_CHARS ||
    body.command.includes("\0")
  ) {
    throw new Error("INVALID_COMMAND");
  }

  const cwd = body.cwd === undefined ? "." : body.cwd;
  if (typeof cwd !== "string" || cwd.length > 500 || cwd.includes("\0")) {
    throw new Error("INVALID_CWD");
  }

  const resolvedCwd = resolve(WORKSPACE, cwd);
  if (
    resolvedCwd !== WORKSPACE &&
    !resolvedCwd.startsWith(WORKSPACE + sep)
  ) {
    throw new Error("CWD_OUTSIDE_WORKSPACE");
  }

  let timeoutSeconds = Number(
    body.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS
  );

  if (!Number.isFinite(timeoutSeconds)) {
    throw new Error("INVALID_TIMEOUT");
  }

  timeoutSeconds = Math.max(
    1,
    Math.min(Math.floor(timeoutSeconds), MAX_TIMEOUT_SECONDS)
  );

  return {
    id: body.id,
    command: body.command,
    cwd: resolvedCwd,
    timeoutSeconds,
    env: validateEnvironment(body.env)
  };
}

function cleanupMaps() {
  const now = Date.now();

  for (const [id, expiresAt] of completedIds) {
    if (expiresAt <= now) completedIds.delete(id);
  }

  for (const [key, value] of requestCounters) {
    if (value.minute < Math.floor(now / 60_000) - 2) {
      requestCounters.delete(key);
    }
  }
}

function appendLimited(buffer, chunk, state) {
  if (state.total >= OUTPUT_LIMIT_BYTES) {
    state.truncated = true;
    return buffer;
  }

  const incoming = Buffer.from(chunk);
  const remaining = OUTPUT_LIMIT_BYTES - state.total;
  const accepted = incoming.subarray(0, Math.max(remaining, 0));

  state.total += accepted.length;

  if (accepted.length < incoming.length) {
    state.truncated = true;
  }

  return buffer + accepted.toString("utf8");
}

function terminateProcessGroup(pid, signal = "SIGTERM") {
  if (!pid) return;

  try {
    process.kill(-pid, signal);
  } catch {
    // O processo ou grupo já pode ter encerrado.
  }
}

function executeCommand(payload) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn("/bin/bash", ["--noprofile", "--norc", "-lc", payload.command], {
      cwd: payload.cwd,
      uid: RUNNER_UID,
      gid: RUNNER_GID,
      detached: true,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...SAFE_BASE_ENV,
        ...payload.env
      }
    });

    activeExecutions.set(payload.id, child);

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const outputState = { total: 0, truncated: false };

    child.stdout.on("data", (chunk) => {
      stdout = appendLimited(stdout, chunk, outputState);
    });

    child.stderr.on("data", (chunk) => {
      stderr = appendLimited(stderr, chunk, outputState);
    });

    const timeout = setTimeout(() => {
      timedOut = true;
      terminateProcessGroup(child.pid, "SIGTERM");

      setTimeout(() => {
        terminateProcessGroup(child.pid, "SIGKILL");
      }, 3_000).unref();
    }, payload.timeoutSeconds * 1_000);

    child.once("error", (error) => {
      clearTimeout(timeout);
      activeExecutions.delete(payload.id);
      rejectPromise(error);
    });

    child.once("close", (exitCode, signal) => {
      clearTimeout(timeout);
      activeExecutions.delete(payload.id);

      // Encerra filhos que tentaram continuar em segundo plano.
      terminateProcessGroup(child.pid, "SIGTERM");

      resolvePromise({
        success: exitCode === 0 && !timedOut,
        exitCode,
        signal,
        timedOut,
        truncated: outputState.truncated,
        stdout,
        stderr
      });
    });
  });
}

const server = http.createServer(async (request, response) => {
  cleanupMaps();

  if (request.method === "OPTIONS") {
    json(response, 204, {});
    return;
  }

  if (request.method === "GET" && request.url === "/") {
    json(response, 200, {
      ok: true,
      service: "Arena Render Linux Terminal",
      version: "1.0.0",
      message: "Use a extensão Arena Render Terminal para conectar."
    });
    return;
  }

  if (request.method === "GET" && request.url === "/health") {
    json(response, 200, {
      ok: true,
      service: "arena-render-linux-terminal",
      activeExecutions: activeExecutions.size
    });
    return;
  }

  if (request.method === "GET" && request.url === "/v1/status") {
    if (!requireAuth(request, response)) return;

    json(response, 200, {
      ok: true,
      version: "1.0.0",
      workspace: WORKSPACE,
      limits: {
        maxConcurrent: MAX_CONCURRENT,
        maxTimeoutSeconds: MAX_TIMEOUT_SECONDS,
        maxOutputBytes: OUTPUT_LIMIT_BYTES,
        maxCommandChars: COMMAND_LIMIT_CHARS
      },
      runtimes: [
        "bash/sh",
        "Node.js/npm/npx",
        "Python 3/pip/venv",
        "C/C++/make/cmake",
        "Java 17",
        "Go",
        "Rust/Cargo",
        "Ruby",
        "PHP",
        "Perl",
        "Lua 5.4"
      ],
      internetAccess: true
    });
    return;
  }

  if (request.method === "POST" && request.url === "/v1/execute") {
    if (!requireAuth(request, response)) return;

    if (!checkRateLimit(request)) {
      json(response, 429, { ok: false, error: "RATE_LIMITED" });
      return;
    }

    if (activeExecutions.size >= MAX_CONCURRENT) {
      json(response, 429, { ok: false, error: "EXECUTOR_BUSY" });
      return;
    }

    try {
      const body = await readJson(request);
      const payload = validateRequest(body);

      if (completedIds.has(payload.id) || activeExecutions.has(payload.id)) {
        json(response, 409, { ok: false, error: "DUPLICATE_ID" });
        return;
      }

      completedIds.set(payload.id, Date.now() + 15 * 60_000);
      const startedAt = Date.now();
      const result = await executeCommand(payload);

      json(response, result.success ? 200 : 422, {
        ok: result.success,
        id: payload.id,
        durationMs: Date.now() - startedAt,
        ...result
      });
    } catch (error) {
      const code = error instanceof Error ? error.message : "UNKNOWN_ERROR";

      const status =
        code === "BODY_TOO_LARGE" ? 413 :
        code.startsWith("INVALID") ||
        code.startsWith("CWD_") ||
        code.startsWith("TOO_") ||
        code.startsWith("SENSITIVE_") ? 400 :
        500;

      json(response, status, { ok: false, error: code });
    }

    return;
  }

  if (request.method === "POST" && request.url === "/v1/cancel") {
    if (!requireAuth(request, response)) return;

    try {
      const body = await readJson(request);
      const id = body?.id;
      const child = typeof id === "string" ? activeExecutions.get(id) : null;

      if (!child) {
        json(response, 404, { ok: false, error: "EXECUTION_NOT_FOUND" });
        return;
      }

      terminateProcessGroup(child.pid, "SIGTERM");
      json(response, 200, { ok: true, id, cancelled: true });
    } catch (error) {
      json(response, 400, {
        ok: false,
        error: error instanceof Error ? error.message : "INVALID_REQUEST"
      });
    }

    return;
  }

  json(response, 404, { ok: false, error: "NOT_FOUND" });
});

server.listen(PORT, HOST, () => {
  console.log(`Arena Render Linux Terminal ouvindo em http://${HOST}:${PORT}`);
  console.log(`Workspace dos comandos: ${WORKSPACE}`);
  console.log(`Tempo máximo por execução: ${MAX_TIMEOUT_SECONDS}s`);
  console.log("Acesso externo exige Bearer token e X-Arena-Bridge: 1.");
});
