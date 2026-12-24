/**
 * Remote Control Server for the Naukri automations.
 *
 * Lets a phone (over Tailscale) start / stop the Naukri flows on this laptop
 * and watch their logs. Zero dependencies: built-in http, fs, path, crypto,
 * child_process only. Does NOT modify or import the existing agents; it runs
 * them as child processes exactly like the .bat files do.
 *
 *   node scripts/remote/remote-control-server.js
 *
 * Config: config/remote-control.json (created on first run with a random PIN).
 * Logs:   logs/remote/<runId>.log, index in logs/remote/runs.json
 */

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const os = require("os");
const { spawn, execFile } = require("child_process");
const questionReview = require("./question-review");
const answerBank = require("./answer-bank");

const ROOT = path.resolve(__dirname, "..", "..");
const CONFIG_FILE = path.join(ROOT, "config", "remote-control.json");
const UI_FILE = path.join(ROOT, "ui", "remote", "index.html");
const LOG_DIR = path.join(ROOT, "logs", "remote");
const RUNS_FILE = path.join(LOG_DIR, "runs.json");
const MAX_RUNS_KEPT = 100;
const MAX_LINES_IN_MEMORY = 5000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// Both flows start through run-flow.js, which loads the phone answer bank first.
const FLOW_LAUNCHER = path.join("scripts", "remote", "run-flow.js");
const FLOWS = {
  "naukri-apply": { label: "Naukri – Apply from profile recommendations" },
  "naukri-search": { label: "Naukri – Search & Apply (config/naukri-search.json)" }
};

// ---------------------------------------------------------------- config

function loadConfig() {
  let config = null;
  try {
    config = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error(`Cannot read ${CONFIG_FILE}: ${error.message}`);
  }
  if (!config) {
    config = { port: 4100, pin: String(crypto.randomInt(100000, 1000000)) };
    fs.writeFileSync(CONFIG_FILE, `${JSON.stringify(config, null, 2)}\n`, "utf8");
    console.log(`Created ${CONFIG_FILE} with a new random PIN.`);
  }
  config.port = Number(config.port) || 4100;
  config.pin = String(config.pin || "").trim();
  if (config.pin.length < 4) throw new Error("config/remote-control.json: pin must be at least 4 characters.");
  return config;
}

const CONFIG = loadConfig();
fs.mkdirSync(LOG_DIR, { recursive: true });

// ---------------------------------------------------------------- network guard
// Only localhost and Tailscale addresses (100.64.0.0/10, fd7a:115c:a1e0::/48) may connect.

function isAllowedAddress(address) {
  let ip = String(address || "");
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  if (ip === "127.0.0.1" || ip === "::1") return true;
  const v4 = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) return Number(v4[1]) === 100 && Number(v4[2]) >= 64 && Number(v4[2]) <= 127;
  return ip.toLowerCase().startsWith("fd7a:115c:a1e0:");
}

// ---------------------------------------------------------------- auth

const sessions = new Map(); // token -> expiresAt
const failedLogins = new Map(); // ip -> { count, until }

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0) out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function isAuthenticated(req) {
  const token = parseCookies(req.headers.cookie).rc_session;
  const expiresAt = token && sessions.get(token);
  if (!expiresAt) return false;
  if (expiresAt < Date.now()) {
    sessions.delete(token);
    return false;
  }
  return true;
}

function pinMatches(candidate) {
  const a = crypto.createHash("sha256").update(String(candidate || "")).digest();
  const b = crypto.createHash("sha256").update(CONFIG.pin).digest();
  return crypto.timingSafeEqual(a, b);
}

// ---------------------------------------------------------------- run state

let runs = [];
try {
  runs = JSON.parse(fs.readFileSync(RUNS_FILE, "utf8"));
  if (!Array.isArray(runs)) runs = [];
} catch {
  runs = [];
}
// Anything recorded as running belongs to a previous server process.
for (const run of runs) {
  if (run.status === "running") {
    run.status = "unknown";
    run.note = "Remote server restarted while this run was active.";
  }
}

let current = null; // { run, child, lines, lineOffset, logStream, keepAwake }

function saveRuns() {
  runs = runs.slice(-MAX_RUNS_KEPT);
  const tempPath = `${RUNS_FILE}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(runs, null, 2)}\n`, "utf8");
  fs.renameSync(tempPath, RUNS_FILE);
}

function timestampId() {
  const d = new Date();
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

function appendLine(text) {
  if (!current) return;
  const line = `[${new Date().toLocaleTimeString("en-GB")}] ${text}`;
  current.lines.push(line);
  if (current.lines.length > MAX_LINES_IN_MEMORY) {
    const drop = current.lines.length - MAX_LINES_IN_MEMORY;
    current.lines.splice(0, drop);
    current.lineOffset += drop;
  }
  current.logStream.write(`${line}\n`);
}

function attachStream(stream, prefix) {
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", chunk => {
    buffer += chunk.replace(ANSI, "");
    const parts = buffer.split(/\r?\n/);
    buffer = parts.pop();
    for (const part of parts) if (part.trim()) appendLine(prefix + part);
  });
  stream.on("end", () => {
    if (buffer.trim()) appendLine(prefix + buffer);
    buffer = "";
  });
}

// Keeps Windows from sleeping while a run is active (the PowerShell thread
// holds ES_CONTINUOUS | ES_SYSTEM_REQUIRED until it is killed).
function startKeepAwake() {
  const script = [
    "$sig='[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint esFlags);'",
    "$k=Add-Type -MemberDefinition $sig -Name KA -Namespace Win32 -PassThru",
    "[void]$k::SetThreadExecutionState([uint32]'0x80000001')",
    "while($true){Start-Sleep -Seconds 60}"
  ].join(";");
  try {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true,
      stdio: "ignore"
    });
    child.on("error", () => {});
    return child;
  } catch {
    return null;
  }
}

function killTree(pid) {
  return new Promise(resolve => {
    execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => resolve());
  });
}

function buildArgs(options) {
  const args = [];
  const limit = Number(options.limit);
  if (options.limit !== undefined && options.limit !== "" && options.limit !== null) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("Limit must be a whole number between 1 and 500.");
    args.push("--limit", String(limit));
  }
  if (options.dryRun) args.push("--dry-run");
  return args;
}

function startRun(flowId, options) {
  if (current) throw new Error("A run is already in progress. Stop it first.");
  const flow = FLOWS[flowId];
  if (!flow) throw new Error("Unknown flow.");
  const args = buildArgs(options || {});

  const run = {
    id: `${timestampId()}-${flowId}`,
    flow: flowId,
    label: flow.label,
    args,
    startedAt: new Date().toISOString(),
    endedAt: null,
    status: "running",
    exitCode: null,
    stoppedByUser: false
  };
  const logFile = path.join(LOG_DIR, `${run.id}.log`);
  const logStream = fs.createWriteStream(logFile, { flags: "a" });

  const child = spawn(process.execPath, [FLOW_LAUNCHER, flowId, ...args], {
    cwd: ROOT,
    env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });

  current = { run, child, lines: [], lineOffset: 0, logStream, keepAwake: startKeepAwake() };
  run.pid = child.pid;
  runs.push(run);
  saveRuns();

  appendLine(`=== Started ${flow.label} ${args.join(" ")} (pid ${child.pid}) ===`);
  attachStream(child.stdout, "");
  attachStream(child.stderr, "ERR ");

  const finish = (code, errorMessage) => {
    if (!current || current.run !== run) return;
    if (errorMessage) appendLine(`ERR ${errorMessage}`);
    run.endedAt = new Date().toISOString();
    run.exitCode = code;
    run.status = run.stoppedByUser ? "stopped" : code === 0 ? "success" : "failed";
    appendLine(`=== Finished: ${run.status} (exit code ${code}) ===`);
    if (current.keepAwake) current.keepAwake.kill();
    const finished = current;
    lastFinished = { run, lines: finished.lines, lineOffset: finished.lineOffset };
    current = null;
    saveRuns();
    // Collect this run's unanswered questions for the phone (Gemini groups them).
    const note = text => {
      const line = `[${new Date().toLocaleTimeString("en-GB")}] === ${text} ===`;
      finished.lines.push(line);
      finished.logStream.write(`${line}\n`);
    };
    questionReview.afterRun(run.flow, run.startedAt, note)
      .then(added => {
        run.newQuestions = added;
        saveRuns();
      })
      .catch(error => note(`Could not collect questions: ${error.message}`))
      .finally(() => finished.logStream.end());
  };
  child.on("error", error => finish(-1, error.message));
  child.on("close", code => finish(code === null ? -1 : code));
  return run;
}

let lastFinished = null; // keeps the last run's lines visible after it ends

async function stopRun() {
  if (!current) throw new Error("Nothing is running.");
  current.run.stoppedByUser = true;
  appendLine("=== Stop requested from phone: killing process tree (node + Edge) ===");
  await killTree(current.child.pid);
}

// ---------------------------------------------------------------- http helpers

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== "string" && !Buffer.isBuffer(body);
  res.writeHead(status, {
    "Content-Type": isJson ? "application/json; charset=UTF-8" : "text/plain; charset=UTF-8",
    "Cache-Control": "no-store",
    ...headers
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

function readBody(req, maxBytes = 10000) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", chunk => {
      data += chunk;
      if (data.length > maxBytes) {
        reject(new Error("Body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
  });
}

function statusPayload(since) {
  const source = current || lastFinished;
  let lines = [];
  let nextLine = 0;
  if (source) {
    const total = source.lineOffset + source.lines.length;
    const from = Math.max(Number(since) || 0, source.lineOffset);
    lines = source.lines.slice(from - source.lineOffset);
    nextLine = total;
  }
  return {
    running: Boolean(current),
    run: source ? source.run : null,
    lines,
    nextLine,
    host: os.hostname()
  };
}

// ---------------------------------------------------------------- server

const server = http.createServer(async (req, res) => {
  const ip = req.socket.remoteAddress;
  if (!isAllowedAddress(ip)) {
    req.socket.destroy();
    return;
  }

  const url = new URL(req.url, "http://localhost");
  const route = `${req.method} ${url.pathname}`;

  try {
    if (route === "GET /" || route === "GET /index.html") {
      return send(res, 200, fs.readFileSync(UI_FILE), { "Content-Type": "text/html; charset=UTF-8" });
    }

    if (route === "POST /api/login") {
      const block = failedLogins.get(ip);
      if (block && block.until > Date.now()) return send(res, 429, { error: "Too many wrong PINs. Try again in a few minutes." });
      const body = await readBody(req);
      if (!pinMatches(body.pin)) {
        const lockExpired = block && block.until && block.until <= Date.now();
        const count = (block && !lockExpired ? block.count : 0) + 1;
        failedLogins.set(ip, { count, until: count >= 5 ? Date.now() + 10 * 60 * 1000 : 0 });
        return send(res, 401, { error: "Wrong PIN." });
      }
      failedLogins.delete(ip);
      const token = crypto.randomBytes(32).toString("hex");
      sessions.set(token, Date.now() + SESSION_TTL_MS);
      return send(res, 200, { ok: true }, {
        "Set-Cookie": `rc_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`
      });
    }

    if (!url.pathname.startsWith("/api/")) return send(res, 404, "Not found");
    if (!isAuthenticated(req)) return send(res, 401, { error: "Login required." });

    if (route === "GET /api/flows") {
      return send(res, 200, Object.entries(FLOWS).map(([id, flow]) => ({ id, label: flow.label })));
    }
    if (route === "GET /api/status") {
      return send(res, 200, statusPayload(url.searchParams.get("since")));
    }
    if (route === "POST /api/start") {
      const body = await readBody(req);
      return send(res, 200, { ok: true, run: startRun(body.flow, body) });
    }
    if (route === "POST /api/stop") {
      await stopRun();
      return send(res, 200, { ok: true });
    }
    if (route === "GET /api/runs") {
      return send(res, 200, runs.slice().reverse());
    }
    if (route === "GET /api/log") {
      const id = String(url.searchParams.get("id") || "");
      if (!/^[\w-]+$/.test(id) || !runs.some(run => run.id === id)) return send(res, 404, { error: "Unknown run." });
      const file = path.join(LOG_DIR, `${id}.log`);
      const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
      return send(res, 200, text.length > 400000 ? `...(truncated)\n${text.slice(-400000)}` : text);
    }
    if (route === "GET /api/questions") {
      return send(res, 200, questionReview.view());
    }
    if (route === "POST /api/questions/regroup") {
      questionReview.regroup().catch(() => {});
      return send(res, 200, { ok: true });
    }
    if (route === "POST /api/questions/import-queue") {
      const added = await questionReview.importReviewQueue(() => {});
      return send(res, 200, { ok: true, added });
    }
    if (route === "POST /api/questions/answers") {
      const body = await readBody(req, 200000);
      return send(res, 200, { ok: true, ...questionReview.submit(body) });
    }
    if (route === "GET /api/phone-answers") {
      return send(res, 200, answerBank.loadAnswers().slice().reverse());
    }
    if (route === "POST /api/phone-answers/delete") {
      const body = await readBody(req);
      return send(res, 200, { ok: answerBank.deleteAnswer(String(body.id || "")) });
    }
    if (route === "POST /api/logout") {
      sessions.delete(parseCookies(req.headers.cookie).rc_session);
      return send(res, 200, { ok: true }, { "Set-Cookie": "rc_session=; Path=/; Max-Age=0" });
    }
    return send(res, 404, { error: "Not found" });
  } catch (error) {
    return send(res, 400, { error: error.message });
  }
});

server.listen(CONFIG.port, "0.0.0.0", () => {
  console.log("==================================================");
  console.log(` Naukri Remote Control running on port ${CONFIG.port}`);
  console.log(` Phone (Tailscale): http://${os.hostname().toLowerCase()}:${CONFIG.port}`);
  console.log(` This laptop:       http://localhost:${CONFIG.port}`);
  console.log(` PIN is in config/remote-control.json`);
  console.log(" Only localhost and Tailscale devices can connect.");
  console.log("==================================================");
});

async function shutdown() {
  if (current) {
    console.log("Stopping active run before exit...");
    current.run.stoppedByUser = true;
    await killTree(current.child.pid);
  }
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
