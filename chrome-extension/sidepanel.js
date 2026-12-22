const urlInput = document.getElementById("urlInput");
const goBtn = document.getElementById("goBtn");
const frame = document.getElementById("frame");

const DEFAULT_URL = "http://127.0.0.1:28894";

function loadUrl(u) {
  const clean = (u || DEFAULT_URL).trim();
  urlInput.value = clean;
  chrome.storage.local.set({ opencodeUrl: clean });
  frame.src = clean;
}

chrome.storage.local.get(["opencodeUrl"], (d) => {
  loadUrl(d.opencodeUrl || DEFAULT_URL);
});

goBtn.addEventListener("click", () => loadUrl(urlInput.value));
urlInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") loadUrl(urlInput.value);
});
