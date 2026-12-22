# Universal AI Chrome Bridge + OpenCode Any-Model Tool Bridge

Let **ANY AI model or agent** (Claude Code, OpenCode, Cursor, FreeLLMAPI, Gemma, custom scripts) control your **real, logged-in Chrome** (apply to jobs, fill forms, click buttons, read pages) and run commands on your PC. Zero npm dependencies.

---

## Part 1: Universal Chrome Extension + Bridge (Works with ANY AI)

```text
[Claude Code / OpenCode / Cursor / Any Script] ──► [chrome-bridge (127.0.0.1:4142)] ◄──► [Chrome Extension] ──► [Your Real Chrome]
```

### 1. Load the Chrome Extension (10 seconds)
1. Open `chrome://extensions` in your Chrome.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the `chrome-extension` folder.
4. Pin **Universal AI Chrome Bridge** to your toolbar (it has a live status badge + 1-click **Pause AI Control** button).

### 2. Start the Chrome Bridge Server
Double-click `start-chrome-bridge.bat` (or run `node chrome-bridge/server.js`).
The extension badge will turn green (`ON`).

### 3. Connect ANY AI Agent

#### OpenCode (`%USERPROFILE%\.config\opencode\opencode.json`)
```json
"mcp": {
  "chrome-bridge": {
    "type": "local",
    "command": ["node", "C:/Users/TS MEDIA/.gemini/antigravity/scratch/llm-tool-bridge/chrome-bridge/mcp.js"],
    "enabled": true
  }
}
```

#### Claude Code
```bash
claude mcp add chrome-bridge -- node "C:/Users/TS MEDIA/.gemini/antigravity/scratch/llm-tool-bridge/chrome-bridge/mcp.js"
```

#### Any Script / Custom LLM API (HTTP)
```bash
curl -X POST http://127.0.0.1:4142/tool \
  -H "Content-Type: application/json" \
  -d '{"action":"chrome_fill_form","params":{"fields":{"First Name":"John","Email":"john@example.com"}}}'
```

### Available Tools
- `chrome_list_tabs`, `chrome_open`, `chrome_switch_tab`, `chrome_close_tab`
- `chrome_read_page` (returns page text + all form fields, labels, and buttons)
- `chrome_click` (click by CSS selector or visible text like `"Apply"` / `"Next"`)
- `chrome_fill` & `chrome_fill_form` (fill job application forms; works with React/Workday/Greenhouse/Lever)
- `chrome_press_key`, `chrome_eval`, `chrome_screenshot`

---

## Part 2: OpenCode Any-Model Tool Bridge (`proxy.js`)

Lets models without native tool calling (FreeLLMAPI, Gemma, routers) call tools in OpenCode.
1. Edit `start.bat` with your `UPSTREAM_URL` and double-click it.
2. Merge `opencode.example.json` into `%USERPROFILE%\.config\opencode\opencode.json`.
