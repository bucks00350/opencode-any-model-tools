#!/usr/bin/env node
// Universal Chrome Bridge Server (zero dependencies, Node 18+)
// Connects ANY AI agent/model (via MCP or HTTP) to the Chrome Extension.
// Listens ONLY on 127.0.0.1 for security.

const http = require("http");

const HOST = "127.0.0.1";
const PORT = Number(process.env.CHROME_BRIDGE_PORT || 4142);

// Sheet actions and form fills get more time.
const SHEET_ACTIONS = new Set(["chrome_read_cell", "chrome_write_cell", "chrome_fill", "chrome_fill_form"]);

let lastPollAt = 0;
let pollWaiter = null; // { res, timer }
const queue = [];      // [{ id, action, params }]
const pending = new Map(); // id -> { resolve, reject, timer }
const logs = [];       // recent actions for popup UI

function addLog(action, status, detail = "") {
  logs.unshift({ time: new Date().toLocaleTimeString(), action, status, detail: String(detail).slice(0, 120) });
  if (logs.length > 200) logs.pop();
}

function isConnected() {
  return Date.now() - lastPollAt < 30000;
}

function dispatchToExtension(action, params = {}, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    if (!isConnected() && !pollWaiter) {
      return reject(new Error("Chrome extension is not connected. Open Chrome and make sure the extension is enabled and not paused."));
    }
    const id = "cmd_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
    const expiresAt = Date.now() + timeoutMs;
    const timer = setTimeout(() => {
      pending.delete(id);
      const qi = queue.findIndex((j) => j.id === id);
      if (qi >= 0) queue.splice(qi, 1);
      addLog(action, "timeout");
      reject(new Error(`Timed out waiting for Chrome extension (${action})`));
    }, timeoutMs);

    pending.set(id, { resolve, reject, timer, action });
    const job = { id, action, params, expiresAt };

    if (pollWaiter) {
      const w = pollWaiter;
      pollWaiter = null;
      clearTimeout(w.timer);
      w.res.writeHead(200, corsHeaders());
      w.res.end(JSON.stringify(job));
    } else {
      queue.push(job);
    }
  });
}

function corsHeaders() {
  return {
    "Content-Type": "application/json",
  };
}

// Only local programs and Chrome extensions may use the bridge. Websites always send an
// Origin header on POST, and cannot add X-Chrome-Bridge without a CORS preflight (refused here).
function isAllowed(req) {
  const host = String(req.headers.host || "").toLowerCase();
  if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}`) return false; // DNS rebinding
  const origin = req.headers.origin;
  if (origin && !origin.startsWith("chrome-extension://")) return false;
  if ((req.url === "/poll" || req.url === "/result") && req.headers["x-chrome-bridge"] !== "1") return false;
  return true;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS" || !isAllowed(req)) {
    res.writeHead(403, corsHeaders());
    return res.end(JSON.stringify({ ok: false, error: "Blocked: only local programs and the Chrome extension can use this bridge." }));
  }

  try {
    // 1. Health & status (used by extension popup and scripts)
    if (req.method === "GET" && req.url === "/status") {
      res.writeHead(200, corsHeaders());
      return res.end(JSON.stringify({
        ok: true,
        extensionConnected: isConnected(),
        queueLength: queue.length,
        logs,
      }));
    }

    // 2. Extension long-poll for next command
    if (req.method === "GET" && req.url === "/poll") {
      lastPollAt = Date.now();
      if (queue.length > 0) {
        const job = queue.shift();
        res.writeHead(200, corsHeaders());
        return res.end(JSON.stringify(job));
      }
      if (pollWaiter) {
        clearTimeout(pollWaiter.timer);
        pollWaiter.res.writeHead(200, corsHeaders());
        pollWaiter.res.end(JSON.stringify({ noop: true }));
      }
      const timer = setTimeout(() => {
        if (pollWaiter && pollWaiter.res === res) {
          pollWaiter = null;
          res.writeHead(200, corsHeaders());
          res.end(JSON.stringify({ noop: true }));
        }
      }, 20000);
      pollWaiter = { res, timer };
      req.on("close", () => {
        if (pollWaiter && pollWaiter.res === res) {
          clearTimeout(timer);
          pollWaiter = null;
        }
      });
      return;
    }

    // 3. Extension posts command result
    if (req.method === "POST" && req.url === "/result") {
      lastPollAt = Date.now();
      const body = JSON.parse(await readBody(req));
      const p = pending.get(body.id);
      if (p) {
        clearTimeout(p.timer);
        pending.delete(body.id);
        if (body.error) {
          addLog(p.action, "error", body.error);
          p.reject(new Error(body.error));
        } else {
          addLog(p.action, "ok", typeof body.result === "string" ? body.result : "");
          p.resolve(body.result);
        }
      }
      res.writeHead(200, corsHeaders());
      return res.end(JSON.stringify({ ok: true }));
    }

    // 4. Any AI / MCP / curl calls a Chrome tool
    if (req.method === "POST" && req.url === "/tool") {
      const body = JSON.parse(await readBody(req));
      if (!body.action) {
        res.writeHead(400, corsHeaders());
        return res.end(JSON.stringify({ error: "Missing 'action'" }));
      }
      const reqTimeout = Number(body.timeoutMs || body.params?.timeoutMs) || (SHEET_ACTIONS.has(body.action) ? 180000 : 30000);
      const result = await dispatchToExtension(body.action, body.params || {}, reqTimeout);
      res.writeHead(200, corsHeaders());
      return res.end(JSON.stringify({ ok: true, result }));
    }

    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end(`Universal Chrome Bridge running on http://${HOST}:${PORT}\nExtension connected: ${isConnected()}\n`);
  } catch (err) {
    res.writeHead(500, corsHeaders());
    res.end(JSON.stringify({ ok: false, error: err.message }));
  }
});

process.on("uncaughtException", (err) => console.error("[bridge] uncaughtException:", err.message));
process.on("unhandledRejection", (err) => console.error("[bridge] unhandledRejection:", err?.message || err));

server.listen(PORT, HOST, () => {
  console.log(`Universal Chrome Bridge listening on http://${HOST}:${PORT}`);
  console.log("Waiting for Chrome extension to connect...");
});
