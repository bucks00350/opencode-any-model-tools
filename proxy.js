#!/usr/bin/env node
// LLM Tool Bridge: makes ANY OpenAI-compatible model usable for tool calling.
// OpenCode -> this proxy -> FreeLLMAPI (or any upstream).
// Tools are injected into the prompt as text, and the model's text replies
// are parsed back into real OpenAI `tool_calls`, so OpenCode can run them.
// Zero dependencies. Node 18+.

const http = require("http");

const PORT = Number(process.env.PORT || 4141);
const UPSTREAM = (process.env.UPSTREAM_URL || "http://localhost:3000/v1").replace(/\/+$/, "");
const UPSTREAM_KEY = process.env.UPSTREAM_KEY || "";
const DEBUG = process.env.DEBUG === "1";

const log = (...a) => DEBUG && console.log("[bridge]", ...a);

function toolsPrompt(tools) {
  const list = tools.map((t) => {
    const f = t.function || t;
    return `### ${f.name}\n${f.description || ""}\nParameters (JSON Schema):\n${JSON.stringify(f.parameters || {}, null, 0)}`;
  }).join("\n\n");
  return `# TOOLS
You can control the user's computer by calling tools. Available tools:

${list}

# HOW TO CALL A TOOL
To call a tool, output EXACTLY this block (one block per call, valid JSON, no markdown fences):
<tool_call>
{"name": "TOOL_NAME", "arguments": { ... }}
</tool_call>

Rules:
- You may write a short sentence before the block, but NOTHING after the last </tool_call>.
- After calling, STOP and wait. The result will be sent back to you as a message starting with "TOOL RESULT".
- Never invent tool results. Never claim you did something without calling a tool.
- When the task is done, reply normally with no <tool_call> block.`;
}

// Convert OpenAI tool-calling history into plain text messages
function convertMessages(messages, tools) {
  const out = [];
  const sys = tools && tools.length ? toolsPrompt(tools) : null;
  let sysInjected = false;

  for (const m of messages) {
    const content = Array.isArray(m.content)
      ? m.content.map((p) => (p.type === "text" ? p.text : "")).join("\n")
      : m.content || "";

    if (m.role === "system") {
      out.push({ role: "system", content: sys && !sysInjected ? `${content}\n\n${sys}` : content });
      sysInjected = true;
    } else if (m.role === "assistant") {
      let text = content;
      for (const tc of m.tool_calls || []) {
        let args = tc.function.arguments;
        try { args = JSON.parse(args); } catch {}
        text += `\n<tool_call>\n${JSON.stringify({ name: tc.function.name, arguments: args })}\n</tool_call>`;
      }
      out.push({ role: "assistant", content: text.trim() || "(empty)" });
    } else if (m.role === "tool") {
      out.push({ role: "user", content: `TOOL RESULT (${m.name || m.tool_call_id}):\n${content}` });
    } else {
      out.push({ role: m.role, content: m.content });
    }
  }
  if (sys && !sysInjected) out.unshift({ role: "system", content: sys });

  // merge consecutive same-role messages (some models reject them)
  const merged = [];
  for (const m of out) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role && typeof last.content === "string" && typeof m.content === "string") {
      last.content += "\n\n" + m.content;
    } else merged.push({ ...m });
  }
  return merged;
}

// Lenient JSON parse (strips fences, trailing commas)
function looseJSON(s) {
  s = s.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try { return JSON.parse(s); } catch {}
  try { return JSON.parse(s.replace(/,\s*([}\]])/g, "$1")); } catch {}
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch {} }
  return null;
}

function parseToolCalls(text, toolNames) {
  const calls = [];
  const re = /<tool_call>([\s\S]*?)(?:<\/tool_call>|$)/g;
  let m, first = -1;
  while ((m = re.exec(text))) {
    const obj = looseJSON(m[1]);
    if (!obj || !obj.name) continue;
    if (toolNames.size && !toolNames.has(obj.name)) continue;
    if (first < 0) first = m.index;
    let args = obj.arguments ?? obj.parameters ?? obj.args ?? {};
    if (typeof args === "string") args = looseJSON(args) || {};
    calls.push({
      id: "call_" + Math.random().toString(36).slice(2, 12),
      type: "function",
      function: { name: obj.name, arguments: JSON.stringify(args) },
    });
  }
  const content = first >= 0 ? text.slice(0, first).trim() : text;
  return { calls, content };
}

function readBody(req) {
  return new Promise((res, rej) => {
    let d = "";
    req.on("data", (c) => (d += c));
    req.on("end", () => res(d));
    req.on("error", rej);
  });
}

function upstreamHeaders(req) {
  const h = { "Content-Type": "application/json" };
  const key = UPSTREAM_KEY || (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (key) h.Authorization = `Bearer ${key}`;
  return h;
}

async function handleChat(req, res) {
  const body = JSON.parse(await readBody(req));
  const tools = body.tools || [];
  const wantStream = !!body.stream;
  const toolNames = new Set(tools.map((t) => (t.function || t).name));

  const upBody = { ...body, messages: convertMessages(body.messages || [], tools), stream: false };
  delete upBody.tools; delete upBody.tool_choice; delete upBody.parallel_tool_calls;
  delete upBody.stream_options;

  log("->", body.model, "tools:", tools.length, "msgs:", upBody.messages.length);
  const r = await fetch(`${UPSTREAM}/chat/completions`, {
    method: "POST", headers: upstreamHeaders(req), body: JSON.stringify(upBody),
  });
  const raw = await r.text();
  if (!r.ok) {
    log("upstream error", r.status, raw.slice(0, 500));
    res.writeHead(r.status, { "Content-Type": "application/json" });
    return res.end(raw);
  }
  const data = JSON.parse(raw);
  const msg = data.choices?.[0]?.message || {};
  let text = msg.content || "";
  // if upstream DID return native tool calls, keep them
  let calls = msg.tool_calls || [];
  if (!calls.length && tools.length) {
    const p = parseToolCalls(text, toolNames);
    calls = p.calls; if (calls.length) text = p.content;
  }
  log("<-", calls.length ? `tool_calls: ${calls.map((c) => c.function.name).join(", ")}` : `text (${text.length} chars)`);

  const finish = calls.length ? "tool_calls" : data.choices?.[0]?.finish_reason || "stop";
  const id = data.id || "chatcmpl-" + Date.now();
  const created = data.created || Math.floor(Date.now() / 1000);
  const model = data.model || body.model;

  if (!wantStream) {
    const message = { role: "assistant", content: text || null };
    if (calls.length) message.tool_calls = calls;
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ id, object: "chat.completion", created, model,
      choices: [{ index: 0, message, finish_reason: finish }], usage: data.usage }));
  }

  // Emulate SSE stream
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  const send = (delta, fr = null, extra = {}) =>
    res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model,
      choices: [{ index: 0, delta, finish_reason: fr }], ...extra })}\n\n`);
  send({ role: "assistant", content: text || "" });
  calls.forEach((c, i) => send({ tool_calls: [{ index: i, id: c.id, type: "function", function: c.function }] }));
  send({}, finish);
  if (data.usage) res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [], usage: data.usage })}\n\n`);
  res.end("data: [DONE]\n\n");
}

async function passthrough(req, res) {
  const r = await fetch(UPSTREAM + req.url.replace(/^\/v1/, ""), { headers: upstreamHeaders(req) });
  res.writeHead(r.status, { "Content-Type": r.headers.get("content-type") || "application/json" });
  res.end(await r.text());
}

http.createServer(async (req, res) => {
  try {
    if (req.method === "POST" && req.url.startsWith("/v1/chat/completions")) return await handleChat(req, res);
    if (req.method === "GET" && req.url.startsWith("/v1/")) return await passthrough(req, res);
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("LLM Tool Bridge running. Upstream: " + UPSTREAM);
  } catch (e) {
    console.error("[bridge] error:", e.message);
    if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "bridge: " + e.message } }));
  }
}).listen(PORT, () => {
  console.log(`LLM Tool Bridge on http://localhost:${PORT}/v1  ->  ${UPSTREAM}`);
});
