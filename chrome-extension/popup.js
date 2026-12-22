const badge = document.getElementById("badge");
const toggleBtn = document.getElementById("toggleBtn");
const logsEl = document.getElementById("logs");
const groupTitleEl = document.getElementById("groupTitle");
const groupColorEl = document.getElementById("groupColor");

let paused = false;

chrome.storage.local.get(["groupTitle", "groupColor"], (d) => {
  groupTitleEl.value = d.groupTitle || "AI";
  groupColorEl.value = d.groupColor || "orange";
});

function saveGroup() {
  chrome.runtime.sendMessage({
    type: "setGroup",
    groupTitle: groupTitleEl.value.trim() || "AI",
    groupColor: groupColorEl.value || "orange",
  });
}

groupTitleEl.addEventListener("change", saveGroup);
groupColorEl.addEventListener("change", saveGroup);

async function refresh() {
  chrome.runtime.sendMessage({ type: "getState" }, async (state) => {
    paused = !!state?.paused;
    toggleBtn.textContent = paused ? "Resume AI Control" : "Pause AI Control";
    toggleBtn.className = paused ? "" : "stop";

    if (paused) {
      badge.textContent = "Paused";
      badge.className = "badge paused";
      return;
    }

    try {
      const res = await fetch("http://127.0.0.1:4142/status");
      const data = await res.json();
      badge.textContent = data.extensionConnected ? "Connected" : "Waiting...";
      badge.className = data.extensionConnected ? "badge on" : "badge off";
      if (data.logs && data.logs.length) {
        logsEl.innerHTML = data.logs
          .map((l) => `<div class="log">[${l.time}] <b>${l.action}</b> (${l.status})</div>`)
          .join("");
      } else {
        logsEl.textContent = "Connected. Waiting for AI commands...";
      }
    } catch {
      badge.textContent = "Bridge Offline";
      badge.className = "badge off";
      logsEl.textContent = "Start chrome-bridge (start-chrome-bridge.bat) on your PC.";
    }
  });
}

toggleBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "setPaused", paused: !paused }, () => refresh());
});

document.getElementById("sidePanelBtn").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab && chrome.sidePanel) {
    await chrome.sidePanel.open({ windowId: tab.windowId });
    window.close();
  }
});

refresh();
setInterval(refresh, 2500);
