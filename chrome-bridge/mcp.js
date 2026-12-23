#!/usr/bin/env node
// Universal Chrome MCP Server (zero dependencies, Node 18+)
// Plug this into Claude Code, OpenCode, Cursor, Windsurf, or any MCP client.
// Forwards tool calls to the local Chrome Bridge Server (http://127.0.0.1:4142).

const readline = require("readline");

const BRIDGE_URL = (process.env.CHROME_BRIDGE_URL || "http://127.0.0.1:4142").replace(/\/+$/, "");

const TOOLS = [
  {
    name: "chrome_list_tabs",
    description: "List all open tabs in the user's real Chrome browser (id, title, url, active).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "chrome_open",
    description: "Open a URL in Chrome (in a new tab by default, or navigate the active tab).",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Full URL to open (e.g. https://linkedin.com/jobs)" },
        newTab: { type: "boolean", description: "Open in a new tab (default true)" },
      },
      required: ["url"],
    },
  },
  {
    name: "chrome_switch_tab",
    description: "Switch focus to an existing Chrome tab by its tabId.",
    inputSchema: {
      type: "object",
      properties: { tabId: { type: "number" } },
      required: ["tabId"],
    },
  },
  {
    name: "chrome_close_tab",
    description: "Close a Chrome tab by its tabId.",
    inputSchema: {
      type: "object",
      properties: { tabId: { type: "number" } },
      required: ["tabId"],
    },
  },
  {
    name: "chrome_read_page",
    description: "Read the active Chrome tab: title, URL, visible text, and all interactive elements (buttons, links, form inputs, labels, placeholders, selectors). Great for inspecting job application forms before filling them.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional tabId (defaults to active tab)" },
        maxTextLength: { type: "number", description: "Max page text characters (default 6000)" },
      },
    },
  },
  {
    name: "chrome_click",
    description: "Click an element on the page by CSS selector OR visible text (e.g. 'Apply', 'Submit', 'Next').",
    inputSchema: {
      type: "object",
      properties: {
        selector: { type: "string", description: "CSS selector (optional if text is given)" },
        text: { type: "string", description: "Visible button/link text to match (optional if selector is given)" },
        tabId: { type: "number" },
      },
    },
  },
  {
    name: "chrome_fill",
    description: "Fill an input, textarea, or select dropdown by CSS selector OR by its label/placeholder/name (works with React/Workday/Greenhouse/Lever forms).",
    inputSchema: {
      type: "object",
      properties: {
        selector: { type: "string", description: "CSS selector (optional if label is given)" },
        label: { type: "string", description: "Label, placeholder, aria-label, or field name (e.g. 'First Name', 'Email')" },
        value: { type: "string", description: "Value to enter or option to select" },
        tabId: { type: "number" },
      },
      required: ["value"],
    },
  },
  {
    name: "chrome_fill_form",
    description: "Fill multiple form fields at once. Pass an object mapping field label/placeholder/selector to its value (ideal for job applications).",
    inputSchema: {
      type: "object",
      properties: {
        fields: {
          type: "object",
          description: "Map of field label/placeholder/selector -> value, e.g. {\"First Name\": \"John\", \"Email\": \"john@example.com\"}",
          additionalProperties: { type: "string" },
        },
        tabId: { type: "number" },
      },
      required: ["fields"],
    },
  },
  {
    name: "chrome_press_key",
    description: "Press a keyboard key or combo (e.g. 'Enter', 'Control+V', 'Control+Home', 'Shift+ArrowDown') on the active element.",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string" },
        tabId: { type: "number" },
      },
      required: ["key"],
    },
  },
  {
    name: "chrome_clipboard_write",
    description: "Write text directly to the system clipboard from Chrome.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" }, tabId: { type: "number" } },
      required: ["text"],
    },
  },
  {
    name: "chrome_download",
    description: "Download a file by URL using Chrome's download manager.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string" }, filename: { type: "string" } },
      required: ["url"],
    },
  },
  {
    name: "chrome_upload",
    description: "Upload a local file (e.g. CV/resume PDF) to a file input (<input type='file'>) using a CSS selector.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: { type: "string", description: "Absolute local path to the file (e.g. C:\\Users\\...\\resume.pdf)" },
        selector: { type: "string", description: "CSS selector for file input (default input[type='file'])" },
        tabId: { type: "number" },
      },
      required: ["filePath"],
    },
  },
  {
    name: "chrome_network_log",
    description: "Get recent HTTP requests and status codes (great for confirming form POST submissions).",
    inputSchema: {
      type: "object",
      properties: { tabId: { type: "number" }, limit: { type: "number" } },
    },
  },
  {
    name: "chrome_wait_network_idle",
    description: "Wait until Chrome has no recent network activity (page finished loading/submitting).",
    inputSchema: {
      type: "object",
      properties: { idleMs: { type: "number" }, timeoutMs: { type: "number" } },
    },
  },
  {
    name: "chrome_handle_dialogs",
    description: "Auto-handle window.alert/confirm/prompt dialogs on the page so they don't block automation.",
    inputSchema: {
      type: "object",
      properties: { accept: { type: "boolean" }, promptText: { type: "string" }, tabId: { type: "number" } },
    },
  },
  {
    name: "chrome_wait_for",
    description: "Wait until specific text or a CSS selector appears on the page (useful after clicking Next on multi-page forms).",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Text to wait for" },
        selector: { type: "string", description: "CSS selector to wait for" },
        timeoutMs: { type: "number", description: "Max wait in ms (default 10000)" },
        tabId: { type: "number" },
      },
    },
  },
  {
    name: "chrome_wait_ready",
    description: "Wait until a Chrome tab finishes loading (status === 'complete').",
    inputSchema: {
      type: "object",
      properties: { tabId: { type: "number" }, timeoutMs: { type: "number" } },
    },
  },
  {
    name: "chrome_get_url",
    description: "Get the current URL, title, and load status of a Chrome tab.",
    inputSchema: {
      type: "object",
      properties: { tabId: { type: "number" } },
    },
  },
  {
    name: "chrome_scroll",
    description: "Smoothly scroll the page up, down, to top, or to bottom.",
    inputSchema: {
      type: "object",
      properties: {
        direction: { type: "string", enum: ["down", "up", "top", "bottom"] },
        amount: { type: "number", description: "Pixels to scroll (default 600)" },
        tabId: { type: "number" },
      },
    },
  },
  {
    name: "chrome_back",
    description: "Navigate back in browser history.",
    inputSchema: { type: "object", properties: { tabId: { type: "number" } } },
  },
  {
    name: "chrome_forward",
    description: "Navigate forward in browser history.",
    inputSchema: { type: "object", properties: { tabId: { type: "number" } } },
  },
  {
    name: "chrome_reload",
    description: "Reload the current Chrome tab.",
    inputSchema: { type: "object", properties: { tabId: { type: "number" } } },
  },
  {
    name: "chrome_hover",
    description: "Move the AI cursor over an element to trigger hover menus/dropdowns.",
    inputSchema: {
      type: "object",
      properties: {
        selector: { type: "string" },
        text: { type: "string" },
        tabId: { type: "number" },
      },
    },
  },
  {
    name: "chrome_get_selection",
    description: "Google Sheets: get the currently selected cell reference (e.g. 'I5') and its value.",
    inputSchema: {
      type: "object",
      properties: { tabId: { type: "number" } },
    },
  },
  {
    name: "chrome_read_cell",
    description: "Google Sheets: read the value of a specific cell by reference (e.g. 'I5').",
    inputSchema: {
      type: "object",
      properties: { cell: { type: "string", description: "Cell ref like 'I5'" }, gid: { type: "string", description: "Sheet tab id, the number after gid= in the URL (default: the open sheet tab)" }, tabId: { type: "number" } },
      required: ["cell"],
    },
  },
  {
    name: "chrome_write_cell",
    description: "Google Sheets: write a value into one cell (e.g. 'I5'). Checks the cell before and after. For a checkbox use TRUE. For a dropdown use the exact option text; a wrong one returns the allowed options. Refuses to replace existing data unless overwrite is true; ask the user first.",
    inputSchema: {
      type: "object",
      properties: {
        cell: { type: "string", description: "Cell ref like 'I5'" },
        value: { type: "string", description: "Text to write into the cell (TRUE ticks a checkbox)" },
        overwrite: { type: "boolean", description: "Replace existing data. Only after the user says yes (default false)" },
        gid: { type: "string", description: "Sheet tab id, the number after gid= in the URL (default: the open sheet tab)" },
        tabId: { type: "number" },
      },
      required: ["cell", "value"],
    },
  },
  {
    name: "chrome_eval",
    description: "Run JavaScript in the active tab and return the result.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "JavaScript expression or IIFE to execute" },
        tabId: { type: "number" },
      },
      required: ["code"],
    },
  },
  {
    name: "chrome_screenshot",
    description: "Take a screenshot of the active Chrome tab (returns a PNG image).",
    inputSchema: { type: "object", properties: {} },
  },
];

async function callBridge(action, params) {
  const res = await fetch(`${BRIDGE_URL}/tool`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, params }),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Bridge HTTP ${res.status}`);
  }
  return data.result;
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on("line", async (line) => {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }

  const { id, method, params } = req;
  if (id === undefined || id === null) return; // notification

  try {
    if (method === "initialize") {
      return send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "universal-chrome-bridge", version: "1.0.0" },
        },
      });
    }

    if (method === "tools/list") {
      return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    }

    if (method === "tools/call") {
      const name = params?.name;
      const args = params?.arguments || {};
      const result = await callBridge(name, args);

      if (name === "chrome_screenshot" && result && result.dataUrl) {
        const base64 = result.dataUrl.replace(/^data:image\/\w+;base64,/, "");
        return send({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "image", data: base64, mimeType: "image/png" }] },
        });
      }

      const text = typeof result === "string" ? result : JSON.stringify(result, null, 2);
      return send({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text }] },
      });
    }

    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (err) {
    send({
      jsonrpc: "2.0",
      id,
      result: { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true },
    });
  }
});
