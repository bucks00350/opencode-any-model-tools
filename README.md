# LLM Tool Bridge

Lets ANY model (FreeLLMAPI, Gemma, routers without tool support...) control your PC through OpenCode.

OpenCode -> Bridge (localhost:4141) -> FreeLLMAPI

The bridge writes the tool list into the prompt as text, then turns the model's
`<tool_call>{...}</tool_call>` replies into real tool calls that OpenCode runs (bash, files, Chrome MCP, etc.).

## Setup
1. Edit `start.bat`: set `UPSTREAM_URL` to your FreeLLMAPI base URL (ending in `/v1`) and run it.
2. Merge `opencode.example.json` into `%USERPROFILE%\.config\opencode\opencode.json`, then put in your key and model IDs.
3. In OpenCode, run `/models` and pick **FreeLLM (Tool Bridge)**.
4. Try: "open chrome and go to youtube.com".

`DEBUG=1` prints every request/tool call in the bridge window.
