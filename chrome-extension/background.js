// Universal AI Chrome Bridge - Background Service Worker (MV3)
const BRIDGE_URL = "http://127.0.0.1:4142";
let polling = false;
let paused = false;
let groupTitle = "AI";
let groupColor = "orange";
const netLog = [];
let lastNetActivity = Date.now();

if (chrome.webRequest) {
  chrome.webRequest.onCompleted.addListener(
    (d) => {
      if (d.url.startsWith("http://127.0.0.1:4142")) return;
      lastNetActivity = Date.now();
      netLog.unshift({ time: new Date().toLocaleTimeString(), method: d.method, status: d.statusCode, type: d.type, url: d.url.slice(0, 140), tabId: d.tabId });
      if (netLog.length > 50) netLog.pop();
    },
    { urls: ["<all_urls>"] }
  );
}

chrome.storage.local.get(["paused", "groupTitle", "groupColor"], (d) => {
  paused = !!d.paused;
  if (d.groupTitle) groupTitle = d.groupTitle;
  if (d.groupColor) groupColor = d.groupColor;
  updateBadge();
  startPolling();
});

chrome.alarms.create("keepalive", { periodInMinutes: 0.4 });
chrome.alarms.onAlarm.addListener(() => {
  if (!polling && !paused) startPolling();
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "setPaused") {
    paused = !!msg.paused;
    chrome.storage.local.set({ paused });
    updateBadge();
    if (!paused && !polling) startPolling();
    sendResponse({ ok: true, paused });
  } else if (msg.type === "setGroup") {
    groupTitle = msg.groupTitle || "AI";
    groupColor = msg.groupColor || "orange";
    chrome.storage.local.set({ groupTitle, groupColor });
    sendResponse({ ok: true });
  } else if (msg.type === "getState") {
    sendResponse({ paused, bridgeUrl: BRIDGE_URL });
  }
  return true;
});

function updateBadge(connected = null) {
  if (paused) {
    chrome.action.setBadgeText({ text: "OFF" });
    chrome.action.setBadgeBackgroundColor({ color: "#6b7280" });
  } else if (connected === true) {
    chrome.action.setBadgeText({ text: "ON" });
    chrome.action.setBadgeBackgroundColor({ color: "#16a34a" });
  } else if (connected === false) {
    chrome.action.setBadgeText({ text: "!" });
    chrome.action.setBadgeBackgroundColor({ color: "#dc2626" });
  }
}

async function startPolling() {
  if (polling || paused) return;
  polling = true;
  while (!paused) {
    try {
      const res = await fetch(`${BRIDGE_URL}/poll`, { cache: "no-store", headers: { "X-Chrome-Bridge": "1" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      updateBadge(true);
      const job = await res.json();
      if (job && job.id && job.action) {
        handleJob(job);
      }
    } catch {
      updateBadge(false);
      await new Promise((r) => setTimeout(r, 2500));
    }
  }
  polling = false;
}

async function handleJob(job) {
  if (job.expiresAt && Date.now() > job.expiresAt) return;
  const glowActions = new Set(["chrome_click", "chrome_fill", "chrome_fill_form"]);
  const showGlow = glowActions.has(job.action);
  if (showGlow) await setPageGlow(job.params?.tabId, true);
  try {
    const result = await executeAction(job.action, job.params || {});
    await fetch(`${BRIDGE_URL}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Chrome-Bridge": "1" },
      body: JSON.stringify({ id: job.id, result }),
    });
  } catch (err) {
    await fetch(`${BRIDGE_URL}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Chrome-Bridge": "1" },
      body: JSON.stringify({ id: job.id, error: err.message || String(err) }),
    });
  } finally {
    if (showGlow) await setPageGlow(job.params?.tabId, false);
  }
}

async function getTargetTab(tabId) {
  if (tabId) {
    try { return await chrome.tabs.get(tabId); } catch {}
  }
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const isWeb = (t) => t && /^https?:\/\//i.test(t.url || "");
  if (isWeb(active)) return active;
  const all = await chrome.tabs.query({ lastFocusedWindow: true });
  const webTabs = all.filter(isWeb);
  if (webTabs.length) return webTabs[webTabs.length - 1];
  if (active) return active;
  throw new Error("No Chrome tab found");
}

const attachedTabs = new Set();
chrome.debugger?.onDetach.addListener((src) => {
  if (src?.tabId) attachedTabs.delete(src.tabId);
});

async function dbgAttach(tabId) {
  if (!chrome.debugger) throw new Error("debugger permission unavailable");
  if (!attachedTabs.has(tabId)) {
    try {
      await chrome.debugger.attach({ tabId }, "1.3");
    } catch (e) {
      if (!String(e.message || "").includes("Another debugger")) throw e;
    }
    attachedTabs.add(tabId);
  }
}

async function dbgSend(tabId, method, params = {}) {
  await dbgAttach(tabId);
  return await chrome.debugger.sendCommand({ tabId }, method, params);
}

const KEY_CODES = {
  Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, Space: 32,
  ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39,
  Home: 36, End: 35, PageUp: 33, PageDown: 34,
};

// Real key codes for punctuation. Using charCodeAt here is wrong: "." is 46 (Delete), "$" is 36 (Home).
const PUNCT_CODES = {
  ";": 186, ":": 186, "=": 187, "+": 187, ",": 188, "<": 188, "-": 189, "_": 189, ".": 190, ">": 190,
  "/": 191, "?": 191, "`": 192, "~": 192, "[": 219, "{": 219, "\\": 220, "|": 220, "]": 221, "}": 221, "'": 222, '"': 222,
};

// "Control+V" -> modifiers + key. A lone "+" or " " is a real character, not Enter.
function parseCombo(combo) {
  const c = String(combo || "Enter");
  if (c === " ") return { rawKey: "Space", mods: [] };
  if (c === "+") return { rawKey: "+", mods: [] };
  if (c.endsWith("++")) return { rawKey: "+", mods: c.slice(0, -2).split("+").map((s) => s.trim()) };
  const parts = c.split("+").map((s) => s.trim());
  return { rawKey: parts.pop() || "Enter", mods: parts };
}

async function dbgPressKey(tabId, combo) {
  const { rawKey, mods: parts } = parseCombo(combo);
  const modsSet = new Set(parts.map((m) => m.toLowerCase()));
  let modifiers = 0;
  if (modsSet.has("alt")) modifiers |= 1;
  if (modsSet.has("control") || modsSet.has("ctrl")) modifiers |= 2;
  if (modsSet.has("meta") || modsSet.has("cmd") || modsSet.has("command")) modifiers |= 4;
  if (modsSet.has("shift")) modifiers |= 8;
  const key = rawKey === "Space" ? " " : rawKey;
  const code = KEY_CODES[rawKey] ? rawKey : (key.length === 1 && /[a-z]/i.test(key) ? "Key" + key.toUpperCase() : rawKey);
  const vk = KEY_CODES[rawKey] || (/^[a-z0-9]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : PUNCT_CODES[key] || 0);
  const isPrintable = key.length === 1 && !(modifiers & 2) && !(modifiers & 4) && !(modifiers & 1);
  // Characters must travel inside the key event. Sending them as separate text makes
  // Google Sheets open the cell for typing, so Space could not tick a checkbox.
  await dbgSend(tabId, "Input.dispatchKeyEvent", {
    type: isPrintable ? "keyDown" : "rawKeyDown",
    ...(isPrintable ? { text: key, unmodifiedText: key } : {}),
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
    modifiers,
  });
  if (rawKey === "Enter") {
    await dbgSend(tabId, "Input.dispatchKeyEvent", {
      type: "char",
      key,
      code,
      text: "\r",
      unmodifiedText: "\r",
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      modifiers,
    });
  }
  await dbgSend(tabId, "Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
    modifiers,
  });
}

async function dbgClickSelector(tabId, selector, alignLeft = false) {
  const pos = await runInTab(tabId, async (sel, left) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const x = Math.round(left ? r.left + 12 : r.left + r.width / 2);
    const y = Math.round(r.top + r.height / 2);
    let c = document.getElementById("__ai_cursor__");
    if (!c) {
      c = document.createElement("div");
      c.id = "__ai_cursor__";
      c.innerHTML = `<svg width="34" height="34" viewBox="0 0 24 24" fill="#2563eb" stroke="#fff" stroke-width="1.6" style="filter:drop-shadow(0 3px 6px rgba(0,0,0,.35))"><path d="M4 2l16 9-7 2-3 8z"/></svg><span id="__ai_cursor_lbl__" style="background:#2563eb;color:#fff;font:700 11px/1 system-ui;padding:3px 7px;border-radius:999px;margin-left:2px;box-shadow:0 2px 6px rgba(0,0,0,.3)">AI • Clicking</span>`;
      Object.assign(c.style, { position: "fixed", top: "0px", left: "0px", zIndex: "2147483647", pointerEvents: "none", display: "flex", alignItems: "center", transition: "transform 0.3s cubic-bezier(0.22,1,0.36,1)", transform: "translate(20px, 20px)" });
      document.documentElement.appendChild(c);
    } else {
      const lbl = c.querySelector("#__ai_cursor_lbl__");
      if (lbl) lbl.textContent = "AI • Clicking";
    }
    c.style.transform = `translate(${x}px, ${y}px)`;
    await new Promise((res) => setTimeout(res, 320));
    const glow = document.createElement("div");
    Object.assign(glow.style, { position: "fixed", left: `${x - 22}px`, top: `${y - 22}px`, width: "44px", height: "44px", borderRadius: "50%", background: "radial-gradient(circle, rgba(59,130,246,0.65) 0%, rgba(59,130,246,0) 70%)", boxShadow: "0 0 18px 6px rgba(59,130,246,0.55)", border: "2px solid rgba(96,165,250,0.9)", zIndex: "2147483646", pointerEvents: "none", transition: "transform 0.45s ease-out, opacity 0.45s ease-out", transform: "scale(0.35)", opacity: "1" });
    document.documentElement.appendChild(glow);
    requestAnimationFrame(() => { glow.style.transform = "scale(1.8)"; glow.style.opacity = "0"; });
    setTimeout(() => glow.remove(), 480);
    return { x, y };
  }, [selector, alignLeft]);
  if (!pos) throw new Error(`Element not found: ${selector}`);
  await dbgSend(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x: pos.x, y: pos.y });
  await dbgSend(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x: pos.x, y: pos.y, button: "left", clickCount: 1 });
  await dbgSend(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x: pos.x, y: pos.y, button: "left", clickCount: 1 });
  await new Promise((r) => setTimeout(r, 120));
}

async function dbgTypeText(tabId, text) {
  await dbgSend(tabId, "Input.insertText", { text: String(text ?? "") });
}

async function ensureAiGroup(tabId) {
  try {
    if (!chrome.tabGroups) return;
    const tab = await chrome.tabs.get(tabId);
    const groups = await chrome.tabGroups.query({ windowId: tab.windowId, title: groupTitle });
    if (groups.length > 0) {
      if (tab.groupId !== groups[0].id) {
        await chrome.tabs.group({ groupId: groups[0].id, tabIds: [tabId] });
      }
      await chrome.tabGroups.update(groups[0].id, { color: groupColor });
    } else {
      const groupId = await chrome.tabs.group({ tabIds: [tabId] });
      await chrome.tabGroups.update(groupId, { title: groupTitle, color: groupColor });
    }
  } catch {}
}

async function setPageGlow(tabId, on) {
  try {
    const tab = await getTargetTab(tabId);
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (active) => {
        let g = document.getElementById("__ai_glow_border__");
        if (active) {
          if (!g) {
            g = document.createElement("div");
            g.id = "__ai_glow_border__";
            Object.assign(g.style, {
              position: "fixed", inset: "0", pointerEvents: "none", zIndex: "2147483645",
              boxShadow: "inset 0 0 0 3px rgba(249,115,22,0.85), inset 0 0 24px rgba(249,115,22,0.35)",
              transition: "opacity 0.3s ease", opacity: "0",
            });
            document.documentElement.appendChild(g);
          }
          requestAnimationFrame(() => { g.style.opacity = "1"; });
        } else if (g) {
          g.style.opacity = "0";
          setTimeout(() => g.remove(), 350);
        }
      },
      args: [on],
    });
  } catch {}
}

async function runInTab(tabId, func, args = []) {
  const tab = await getTargetTab(tabId);
  await ensureAiGroup(tab.id);
  const res = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func,
    args,
  });
  return res?.[0]?.result;
}

// ---------- Google Sheets helpers ----------

// Sheet actions run one at a time, so two calls can never mix their typing.
let sheetQueue = Promise.resolve();
function runSheetJob(fn) {
  const job = sheetQueue.then(fn);
  sheetQueue = job.catch(() => {});
  return job;
}

const cleanCell = (v) => String(v ?? "").replace(/[\u200b\ufeff]/g, "").replace(/\u00a0/g, " ").replace(/\r/g, "").trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getSheetTab(tabId) {
  const tab = await getTargetTab(tabId);
  if (!/^https:\/\/docs\.google\.com\/spreadsheets\//.test(tab.url || "")) {
    throw new Error("This tab is not a Google Sheet. Pass the sheet's tabId (see chrome_list_tabs).");
  }
  return tab;
}

async function sheetState(tabId) {
  const st = await runInTab(tabId, () => {
    const nb = document.querySelector("#t-name-box");
    const fb = document.querySelector("#t-formula-bar-input .cell-input") || document.querySelector('[aria-label="Formula bar"]');
    const box = document.querySelector("#waffle-rich-text-editor")?.closest(".input-box");
    const alertBox = [...document.querySelectorAll('.modal-dialog[role="alertdialog"]')].find((e) => e.getBoundingClientRect().height > 2);
    return {
      editing: !!box && box.getBoundingClientRect().top > -1000, // Sheets parks the editor off-screen when closed
      alert: alertBox ? alertBox.innerText : "",
      cell: nb ? nb.value.trim().toUpperCase() : "",
      value: fb ? fb.innerText : null,
      gid: (location.hash.match(/gid=(\d+)/) || location.search.match(/gid=(\d+)/) || [])[1] || "0",
    };
  });
  if (!st || st.value === null) throw new Error("Google Sheets editor not found on this tab.");
  return { cell: st.cell, value: cleanCell(st.value), gid: st.gid, editing: !!st.editing, alert: cleanCell(st.alert).replace(/\s+/g, " ") };
}

// Closes a "There was a problem" pop-up and returns its text. Left open, it blocks everything after it.
async function closeSheetAlert(tabId) {
  const { alert } = await sheetState(tabId);
  if (!alert) return "";
  await dbgPressKey(tabId, "Escape");
  await sleep(300);
  if ((await sheetState(tabId)).alert) throw new Error(`A pop-up is blocking the sheet: "${alert.slice(0, 200)}". Ask the user to close it.`);
  return alert;
}

// Jumps with the sheet's own range link instead of typing in the name box, then proves it landed.
async function sheetGoto(tabId, ref, gid) {
  if (!/^[A-Z]{1,3}[1-9]\d*$/.test(ref)) throw new Error(`Invalid cell "${ref}". Use one cell like I5.`);
  await closeSheetAlert(tabId);
  const now = await sheetState(tabId);
  if (now.editing) {
    throw new Error(`Cell ${now.cell} is open for typing. Nothing was written. Ask the user to finish, or to press Escape in the sheet.`);
  }
  const target = gid === undefined || gid === null || gid === "" ? now.gid : String(gid);
  if (!/^\d+$/.test(target)) throw new Error(`Invalid gid "${target}".`);
  await runInTab(tabId, (g, r) => {
    const hash = `#gid=${g}&range=${r}`;
    if (location.hash === hash) history.replaceState(history.state, "", `#gid=${g}`);
    location.hash = hash;
  }, [target, ref]);
  let last = null;
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    await sleep(250);
    const st = await sheetState(tabId);
    // Same cell, tab and value twice in a row: the formula bar has caught up.
    if (last && st.cell === ref && st.gid === target && last.cell === ref && last.value === st.value) return st;
    last = st;
  }
  throw new Error(`Could not go to ${ref} (sheet is on ${last?.cell || "unknown"}). Nothing was written.`);
}

async function sheetWrite(tabId, ref, val, gid, overwrite) {
  const before = await sheetGoto(tabId, ref, gid);
  const isBox = /^(TRUE|FALSE)$/.test(before.value);
  if (isBox) {
    if (/^(true|yes|checked|1)$/i.test(val)) val = "TRUE";
    else if (/^(false|no|unchecked|0)$/i.test(val)) val = "FALSE";
    else if (overwrite !== true) throw new Error(`${ref} is a checkbox (${before.value}). Use TRUE to tick it. Nothing was written.`);
  }
  const tickOnly = isBox && before.value === "FALSE" && val === "TRUE"; // ticking an empty box replaces no data
  if (before.value === val) return { cell: ref, written: val, verified: true, note: "Cell already had this value." };
  if (before.value && !tickOnly && overwrite !== true) {
    throw new Error(`${ref} already contains "${before.value.slice(0, 80)}". Nothing was written. Ask the user before using overwrite: true.`);
  }

  const sel = "#t-formula-bar-input .cell-input";
  await dbgClickSelector(tabId, sel);
  const focused = await runInTab(tabId, (s) => {
    const fb = document.querySelector(s);
    if (!fb) return false;
    fb.focus();
    const r = document.createRange();
    r.selectNodeContents(fb);
    const w = window.getSelection();
    w.removeAllRanges();
    w.addRange(r);
    return document.activeElement === fb;
  }, [sel]);
  if (!focused) {
    await dbgPressKey(tabId, "Escape");
    throw new Error("Could not open the formula bar. Nothing was written.");
  }
  if (before.value) await dbgPressKey(tabId, "Backspace");
  if (val) await dbgTypeText(tabId, val);
  await sleep(250);

  // Check the text BEFORE pressing Enter. Escape cancels, so a wrong value is never saved.
  let typed = await sheetState(tabId);
  if (val && typed.value !== val && typed.value.toLowerCase().startsWith(val.toLowerCase())) {
    await dbgPressKey(tabId, "Delete"); // drop Sheets' autocomplete suggestion
    await sleep(150);
    typed = await sheetState(tabId);
  }
  if (typed.value !== val || typed.cell !== ref) {
    await dbgPressKey(tabId, "Escape");
    throw new Error(`Typing check failed for ${ref} (saw "${typed.value.slice(0, 80)}" in ${typed.cell}). Cancelled, nothing was saved.`);
  }
  await dbgPressKey(tabId, "Enter");
  await sleep(500);

  const rejected = await closeSheetAlert(tabId);
  if (rejected) throw new Error(`Google Sheets refused "${val.slice(0, 80)}" in ${ref}. Nothing was saved. ${rejected.slice(0, 400)}`);

  let after;
  try {
    after = await sheetGoto(tabId, ref, before.gid);
  } catch {
    return { cell: ref, written: val, verified: false, now: null, note: "Saved, but could not re-read the cell. Read it again before doing anything else. Do not write it twice." };
  }
  if (after.value === val) return { cell: ref, written: val, verified: true };
  return {
    cell: ref, written: val, verified: false, now: after.value,
    note: "The cell shows a different value. This is normal for dates and money, which Sheets reformats. Otherwise stop and tell the user. Do not undo.",
  };
}

async function executeAction(action, p) {
  switch (action) {
    case "chrome_list_tabs": {
      const tabs = await chrome.tabs.query({});
      return tabs.map((t) => ({ id: t.id, title: t.title, url: t.url, active: t.active }));
    }

    case "chrome_open": {
      const url = /^(https?|file|chrome):\/\//i.test(p.url) ? p.url : "https://" + p.url;
      if (p.newTab === false) {
        const tab = await getTargetTab(p.tabId);
        if (/^https?:\/\//i.test(tab.url || "") && /^https?:\/\//i.test(url)) {
          await runInTab(tab.id, (u) => { window.location.href = u; }, [url]);
        } else {
          await chrome.tabs.update(tab.id, { url, active: true });
        }
        await ensureAiGroup(tab.id);
        return { tabId: tab.id, url };
      }
      const created = await chrome.tabs.create({ url, active: true });
      await ensureAiGroup(created.id);
      return { tabId: created.id, url };
    }

    case "chrome_switch_tab": {
      const tab = await chrome.tabs.update(p.tabId, { active: true });
      // Keep tab active inside its own window without stealing focus from other Chrome profiles/apps
      return { tabId: tab.id, title: tab.title, url: tab.url };
    }

    case "chrome_close_tab": {
      await chrome.tabs.remove(p.tabId);
      return { closed: p.tabId };
    }

    case "chrome_screenshot": {
      const dataUrl = await chrome.tabs.captureVisibleTab(null, { format: "png" });
      return { dataUrl };
    }

    case "chrome_read_page": {
      const tab = await getTargetTab(p.tabId);
      await ensureAiGroup(tab.id);
      const frames = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: (maxLen) => {
          const cssPath = (el) => {
            if (el.id) return "#" + CSS.escape(el.id);
            if (el.name) return `${el.tagName.toLowerCase()}[name="${CSS.escape(el.name)}"]`;
            const cls = (el.className && typeof el.className === "string")
              ? el.className.trim().split(/\s+/).slice(0, 2).map((c) => "." + CSS.escape(c)).join("")
              : "";
            return el.tagName.toLowerCase() + cls;
          };
          const getLabel = (el) => {
            if (el.getAttribute("aria-label")) return el.getAttribute("aria-label");
            if (el.getAttribute("aria-labelledby")) {
              const ids = el.getAttribute("aria-labelledby").split(/\s+/);
              const txt = ids.map((id) => document.getElementById(id)?.innerText || "").join(" ").trim();
              if (txt) return txt;
            }
            if (el.id) {
              const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
              if (l) return l.innerText.trim();
            }
            const parentLabel = el.closest("label");
            if (parentLabel) return parentLabel.innerText.trim();
            const gformItem = el.closest('[role="listitem"]');
            if (gformItem) {
              const heading = gformItem.querySelector('[role="heading"]');
              if (heading) return heading.innerText.trim();
            }
            const fieldWrap = el.closest('[class*="field"], [class*="Field"], [class*="question"], .form-group, li');
            if (fieldWrap) {
              const fl = fieldWrap.querySelector('label, h3, h4, [class*="question-text"], [class*="label"]');
              if (fl && fl.innerText.trim()) return fl.innerText.trim();
            }
            return el.placeholder || el.name || "";
          };
          const queryAllDeep = (sel, root = document) => {
            const out = [...root.querySelectorAll(sel)];
            for (const el of root.querySelectorAll("*")) {
              if (el.shadowRoot) out.push(...queryAllDeep(sel, el.shadowRoot));
            }
            return out;
          };
          const inputs = queryAllDeep("input, textarea, select")
            .filter((el) => el.type !== "hidden" && el.offsetParent !== null)
            .slice(0, 80)
            .map((el) => ({
              tag: el.tagName.toLowerCase(),
              type: el.type || "",
              label: getLabel(el).slice(0, 80),
              placeholder: (el.placeholder || "").slice(0, 60),
              value: el.type === "password" ? "***" : String(el.value || "").slice(0, 60),
              selector: cssPath(el),
            }));
          const buttons = queryAllDeep("button, a, [role='button'], [role='radio'], [role='checkbox'], input[type='submit']")
            .filter((el) => el.offsetParent !== null && (el.innerText || el.value || el.getAttribute("aria-label")))
            .slice(0, 60)
            .map((el) => ({
              tag: el.tagName.toLowerCase(),
              text: (el.innerText || el.value || el.getAttribute("aria-label") || "").trim().slice(0, 60),
              href: el.href || undefined,
              selector: cssPath(el),
            }));
          const pageTextLower = (document.body?.innerText || "").toLowerCase();
          const hasPwd = !!document.querySelector('input[type="password"]');
          const loginRequired = hasPwd || /\b(sign in|log in|login to continue|create an account to apply)\b/.test(pageTextLower) && /\/(login|signin|auth|oauth)\b/i.test(location.href);
          const captchaDetected = !!(
            document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, #cf-turnstile') ||
            /\b(verify you are human|i'm not a robot|security check|captcha|cloudflare)\b/.test(pageTextLower)
          );
          const twoFactorDetected = /\b(two-factor|2fa|verification code|enter the code|authenticator app|one-time password|otp)\b/.test(pageTextLower);
          const recaptchaEl = document.querySelector("#g-recaptcha-response");
          const captchaNotReady = !!(recaptchaEl && !recaptchaEl.value);
          return {
            isTop: window === window.top,
            title: document.title,
            url: location.href,
            ready: document.readyState === "complete",
            blockers: { loginRequired, captchaDetected, captchaNotReady, twoFactorDetected },
            text: (document.body?.innerText || "").slice(0, maxLen || 6000),
            inputs,
            buttons,
          };
        },
        args: [p.maxTextLength || 6000],
      });
      const valid = (frames || []).map((f) => f.result).filter(Boolean);
      const top = valid.find((f) => f.isTop) || valid[0] || {};
      const allInputs = valid.flatMap((f) => f.inputs || []).slice(0, 120);
      const allButtons = valid.flatMap((f) => f.buttons || []).slice(0, 100);
      const extraText = valid.filter((f) => !f.isTop && f.text).map((f) => f.text).join("\n").slice(0, 2000);
      const blockers = {
        loginRequired: valid.some((f) => f.blockers?.loginRequired),
        captchaDetected: valid.some((f) => f.blockers?.captchaDetected),
        captchaNotReady: valid.some((f) => f.blockers?.captchaNotReady),
        twoFactorDetected: valid.some((f) => f.blockers?.twoFactorDetected),
      };
      return {
        title: top.title || tab.title,
        url: top.url || tab.url,
        ready: !!top.ready,
        blockers,
        text: extraText ? `${top.text || ""}\n\n[IFRAME]\n${extraText}` : (top.text || ""),
        inputs: allInputs,
        buttons: allButtons,
      };
    }

    case "chrome_click": {
      const tab = await getTargetTab(p.tabId);
      await ensureAiGroup(tab.id);
      const loc = await runInTab(tab.id, async (selector, text) => {
        const moveCursor = async (el) => {
          let c = document.getElementById("__ai_cursor__");
          if (!c) {
            c = document.createElement("div");
            c.id = "__ai_cursor__";
            c.innerHTML = `<svg width="34" height="34" viewBox="0 0 24 24" fill="#2563eb" stroke="#fff" stroke-width="1.6" style="filter:drop-shadow(0 3px 6px rgba(0,0,0,.35))"><path d="M4 2l16 9-7 2-3 8z"/></svg><span id="__ai_cursor_lbl__" style="background:#2563eb;color:#fff;font:700 11px/1 system-ui;padding:3px 7px;border-radius:999px;margin-left:2px;box-shadow:0 2px 6px rgba(0,0,0,.3)">AI • Clicking</span>`;
            Object.assign(c.style, { position: "fixed", top: "0px", left: "0px", zIndex: "2147483647", pointerEvents: "none", display: "flex", alignItems: "center", transition: "transform 0.35s cubic-bezier(0.22,1,0.36,1)", transform: "translate(20px, 20px)" });
            document.documentElement.appendChild(c);
          } else {
            const lbl = c.querySelector("#__ai_cursor_lbl__");
            if (lbl) lbl.textContent = "AI • Clicking";
          }
          el.scrollIntoView({ behavior: "instant", block: "center" });
          await new Promise((r) => setTimeout(r, 120));
          const rect = el.getBoundingClientRect();
          const x = Math.round(rect.left + rect.width / 2);
          const y = Math.round(rect.top + rect.height / 2);
          c.style.transform = `translate(${x}px, ${y}px)`;
          await new Promise((r) => setTimeout(r, 380));
          const rip = document.createElement("div");
          Object.assign(rip.style, { position: "fixed", left: `${x - 22}px`, top: `${y - 22}px`, width: "44px", height: "44px", borderRadius: "50%", background: "radial-gradient(circle, rgba(59,130,246,0.65) 0%, rgba(59,130,246,0) 70%)", boxShadow: "0 0 18px 6px rgba(59,130,246,0.55)", border: "2px solid rgba(96,165,250,0.9)", zIndex: "2147483646", pointerEvents: "none", transition: "transform 0.45s ease-out, opacity 0.45s ease-out", transform: "scale(0.35)", opacity: "1" });
          document.documentElement.appendChild(rip);
          requestAnimationFrame(() => { rip.style.transform = "scale(1.8)"; rip.style.opacity = "0"; });
          setTimeout(() => rip.remove(), 480);
          return { x, y };
        };
        const queryAllDeep = (sel, root = document) => {
          const out = [...root.querySelectorAll(sel)];
          for (const el of root.querySelectorAll("*")) {
            if (el.shadowRoot) out.push(...queryAllDeep(sel, el.shadowRoot));
          }
          return out;
        };
        let el = selector ? (document.querySelector(selector) || queryAllDeep(selector)[0]) : null;
        if (!el && text) {
          const t = text.toLowerCase().trim();
          const vis = (e) => {
            if (e.offsetParent === null) return false;
            const r = e.getBoundingClientRect();
            return r.width > 2 && r.height > 2;
          };
          const lbl = (e) => (e.innerText || e.value || e.getAttribute("aria-label") || "").trim().toLowerCase();
          const btns = queryAllDeep("button, input[type='submit'], input[type='button'], [role='button']").filter(vis);
          const links = queryAllDeep("a, [role='radio'], [role='checkbox']").filter(vis);
          const fallback = queryAllDeep("label, span, div").filter(vis);
          el = btns.find((e) => lbl(e) === t)
            || links.find((e) => lbl(e) === t)
            || btns.find((e) => !e.closest("footer") && lbl(e).includes(t))
            || links.find((e) => !e.closest("footer") && lbl(e).includes(t))
            || btns.find((e) => lbl(e).includes(t))
            || links.find((e) => lbl(e).includes(t))
            || fallback.find((e) => lbl(e) === t)
            || fallback.find((e) => lbl(e).includes(t));
        }
        if (!el) throw new Error(`Element not found (selector=${selector || ""}, text=${text || ""})`);
        const pos = await moveCursor(el);
        if ((el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio")) || pos.y <= 2 || pos.x <= 2) {
          el.click();
          return { clicked: (el.innerText || el.value || el.tagName).trim().slice(0, 80), x: pos.x, y: pos.y, domClicked: true };
        }
        return { clicked: (el.innerText || el.value || el.tagName).trim().slice(0, 80), x: pos.x, y: pos.y, domClicked: false };
      }, [p.selector || "", p.text || ""]);

      // Dispatch a real trusted mouse click via chrome.debugger (skip if already toggled checkbox/radio in DOM)
      if (!loc.domClicked) {
        await dbgSend(tab.id, "Input.dispatchMouseEvent", { type: "mouseMoved", x: loc.x, y: loc.y });
        await dbgSend(tab.id, "Input.dispatchMouseEvent", { type: "mousePressed", x: loc.x, y: loc.y, button: "left", clickCount: 1 });
        await dbgSend(tab.id, "Input.dispatchMouseEvent", { type: "mouseReleased", x: loc.x, y: loc.y, button: "left", clickCount: 1 });
      }
      return { clicked: true, text: loc.clicked, x: loc.x, y: loc.y };
    }

    case "chrome_fill": {
      return await runInTab(p.tabId, async (selector, label, value, fastMode) => {
        const moveCursor = async (el) => {
          let c = document.getElementById("__ai_cursor__");
          if (!c) {
            c = document.createElement("div");
            c.id = "__ai_cursor__";
            c.innerHTML = `<svg width="34" height="34" viewBox="0 0 24 24" fill="#2563eb" stroke="#fff" stroke-width="1.6" style="filter:drop-shadow(0 3px 6px rgba(0,0,0,.35))"><path d="M4 2l16 9-7 2-3 8z"/></svg><span id="__ai_cursor_lbl__" style="background:#2563eb;color:#fff;font:700 11px/1 system-ui;padding:3px 7px;border-radius:999px;margin-left:2px;box-shadow:0 2px 6px rgba(0,0,0,.3)">AI • Clicking</span>`;
            Object.assign(c.style, { position: "fixed", top: "0px", left: "0px", zIndex: "2147483647", pointerEvents: "none", display: "flex", alignItems: "center", transition: "transform 0.35s cubic-bezier(0.22,1,0.36,1)", transform: "translate(20px, 20px)" });
            document.documentElement.appendChild(c);
          } else {
            const lbl = c.querySelector("#__ai_cursor_lbl__");
            if (lbl) lbl.textContent = "AI • Clicking";
          }
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          await new Promise((r) => setTimeout(r, 150));
          const rect = el.getBoundingClientRect();
          const x = Math.round(rect.left + Math.min(rect.width / 2, 80));
          const y = Math.round(rect.top + rect.height / 2);
          c.style.transform = `translate(${x}px, ${y}px)`;
          await new Promise((r) => setTimeout(r, 380));
        };
        const queryAllDeep = (sel, root = document) => {
          const out = [...root.querySelectorAll(sel)];
          for (const el of root.querySelectorAll("*")) {
            if (el.shadowRoot) out.push(...queryAllDeep(sel, el.shadowRoot));
          }
          return out;
        };
        const findField = (sel, lbl) => {
          if (sel) {
            const direct = document.querySelector(sel) || queryAllDeep(sel)[0];
            if (direct) return { el: direct, matchedLabel: sel };
          }
          const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
          const q = norm(lbl || sel || "");
          const fields = queryAllDeep("input, textarea, select, [contenteditable='true'], [role='combobox'], [aria-haspopup='listbox']").filter((e) => e.type !== "hidden" && e.offsetParent !== null);
          for (const el of fields) {
            let text = [el.getAttribute("aria-label"), el.placeholder, el.name, el.id].filter(Boolean).join(" ");
            if (el.getAttribute("aria-labelledby")) {
              text += " " + el.getAttribute("aria-labelledby").split(/\s+/).map((id) => document.getElementById(id)?.innerText || "").join(" ");
            }
            if (el.id) {
              const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
              if (l) text += " " + l.innerText;
            }
            const pl = el.closest("label");
            if (pl) text += " " + pl.innerText;
            const gf = el.closest('[role="listitem"]')?.querySelector('[role="heading"]');
            if (gf) text += " " + gf.innerText;
            const nt = norm(text);
            if (nt && nt === q) return { el, matchedLabel: text.trim().slice(0, 80) };
          }
          for (const el of fields) {
            let text = [el.getAttribute("aria-label"), el.placeholder, el.name, el.id].filter(Boolean).join(" ");
            if (el.getAttribute("aria-labelledby")) {
              text += " " + el.getAttribute("aria-labelledby").split(/\s+/).map((id) => document.getElementById(id)?.innerText || "").join(" ");
            }
            if (el.id) {
              const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
              if (l) text += " " + l.innerText;
            }
            const pl = el.closest("label");
            if (pl) text += " " + pl.innerText;
            const gf = el.closest('[role="listitem"]')?.querySelector('[role="heading"]');
            if (gf) text += " " + gf.innerText;
            const nt = norm(text);
            if (nt && nt.includes(q)) return { el, matchedLabel: text.trim().slice(0, 80) };
          }
          return null;
        };
        const showKey = (label) => {
          let hud = document.getElementById("__ai_key_hud__");
          if (!hud) {
            hud = document.createElement("div");
            hud.id = "__ai_key_hud__";
            Object.assign(hud.style, { position: "fixed", bottom: "24px", left: "50%", transform: "translateX(-50%)", zIndex: "2147483647", pointerEvents: "none", display: "flex", gap: "6px", alignItems: "center", background: "rgba(17,24,39,0.92)", padding: "8px 14px", borderRadius: "12px", boxShadow: "0 8px 24px rgba(0,0,0,0.4)", border: "1px solid rgba(255,255,255,0.15)", fontFamily: "system-ui, sans-serif", transition: "opacity 0.25s" });
            document.documentElement.appendChild(hud);
          }
          hud.style.opacity = "1";
          const k = (ch) => `<span style="display:inline-block;min-width:22px;text-align:center;padding:4px 7px;background:#374151;color:#f9fafb;border-radius:6px;border-bottom:2px solid #111827;font:600 12px/1 monospace;box-shadow:inset 0 1px 0 rgba(255,255,255,0.2)">${ch === " " ? "Space" : ch.replace(/</g, "&lt;")}</span>`;
          hud.innerHTML = `<span style="color:#60a5fa;font-size:11px;font-weight:700;margin-right:4px">AI TYPING</span>` + [...label.slice(-8)].map(k).join("");
        };
        const hideKey = () => {
          const hud = document.getElementById("__ai_key_hud__");
          if (hud) { hud.style.opacity = "0"; setTimeout(() => hud.remove(), 300); }
        };
        const setVal = async (el, val) => {
          await moveCursor(el);
          const prevOutline = el.style.outline;
          el.style.outline = "2px solid #2563eb";
          el.focus();
          if (el.tagName === "SELECT") {
            const opt = [...el.options].find((o) => o.text.toLowerCase().includes(val.toLowerCase()) || o.value.toLowerCase() === val.toLowerCase());
            if (opt) el.value = opt.value;
            el.dispatchEvent(new Event("change", { bubbles: true }));
          } else if (el.type === "checkbox" || el.type === "radio") {
            const want = !/^(false|no|0|off|unchecked)$/i.test(val.trim());
            if (el.checked !== want) el.click();
          } else if (el.getAttribute("contenteditable") === "true") {
            el.innerText = val;
            el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: val }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          } else if (["date", "datetime-local", "time", "month", "week", "range", "color"].includes(el.type)) {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
            if (setter) setter.call(el, val);
            else el.value = val;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          } else if (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA") {
            // Custom dropdown button (e.g. button[aria-haspopup="listbox"] / div[role="combobox"])
            el.click();
            await new Promise((r) => setTimeout(r, 350));
            const vLow = val.toLowerCase().trim();
            const opts = [...document.querySelectorAll('[role="option"], [role="listbox"] li, [class*="option"]')].filter((o) => o.offsetParent !== null);
            const pick = opts.find((o) => (o.innerText || "").trim().toLowerCase() === vLow)
              || opts.find((o) => (o.innerText || "").trim().toLowerCase().includes(vLow));
            if (pick) pick.click();
          } else {
            const isCombo = el.getAttribute("role") === "combobox"
              || el.getAttribute("aria-autocomplete")
              || el.getAttribute("aria-haspopup") === "listbox"
              || /autocomplete|combobox/i.test(String(el.className || ""));
            if (isCombo) { el.click(); await new Promise((r) => setTimeout(r, 200)); }
            const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
            const setRaw = (v) => { if (setter) setter.call(el, v); else el.value = v; };
            setRaw("");
            el.dispatchEvent(new Event("input", { bubbles: true }));
            const tokens = val.match(/\S+\s*/g) || [val];
            if (fastMode) {
              setRaw(val);
              el.dispatchEvent(new Event("input", { bubbles: true }));
            } else {
              const delay = val.length > 80 ? 35 : 90;
              let cur = "";
              for (const tok of tokens) {
                cur += tok;
                showKey(tok.trim() || " ");
                setRaw(cur);
                el.dispatchEvent(new KeyboardEvent("keydown", { key: tok.slice(-1), bubbles: true }));
                el.dispatchEvent(new Event("input", { bubbles: true }));
                el.dispatchEvent(new KeyboardEvent("keyup", { key: tok.slice(-1), bubbles: true }));
                await new Promise((r) => setTimeout(r, delay + Math.floor(Math.random() * 40)));
              }
            }
            el.dispatchEvent(new Event("change", { bubbles: true }));
            hideKey();
            if (isCombo) {
              await new Promise((r) => setTimeout(r, 350));
              const vLow = val.toLowerCase().trim();
              const opts = [...document.querySelectorAll('[role="option"], [role="listbox"] li, [class*="option"]')].filter((o) => o.offsetParent !== null);
              const pick = opts.find((o) => (o.innerText || "").trim().toLowerCase() === vLow)
                || opts.find((o) => (o.innerText || "").trim().toLowerCase().includes(vLow));
              if (pick) pick.click();
            }
          }
          await new Promise((r) => setTimeout(r, 150));
          el.style.outline = prevOutline;
          el.blur();
        };
        const found = findField(selector, label);
        if (!found) throw new Error(`Field not found (selector=${selector || ""}, label=${label || ""})`);
        await setVal(found.el, String(value));
        return { filled: label || selector, matchedLabel: found.matchedLabel, tag: found.el.tagName.toLowerCase(), valueNow: found.el.value };
      }, [p.selector || "", p.label || "", p.value ?? "", !!p.fast]);
    }

    case "chrome_fill_form": {
      const tab = await getTargetTab(p.tabId);
      await ensureAiGroup(tab.id);
      const frames = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: async (fieldsMap) => {
        const moveCursor = async (el) => {
          let c = document.getElementById("__ai_cursor__");
          if (!c) {
            c = document.createElement("div");
            c.id = "__ai_cursor__";
            c.innerHTML = `<svg width="34" height="34" viewBox="0 0 24 24" fill="#2563eb" stroke="#fff" stroke-width="1.6" style="filter:drop-shadow(0 3px 6px rgba(0,0,0,.35))"><path d="M4 2l16 9-7 2-3 8z"/></svg><span id="__ai_cursor_lbl__" style="background:#2563eb;color:#fff;font:700 11px/1 system-ui;padding:3px 7px;border-radius:999px;margin-left:2px;box-shadow:0 2px 6px rgba(0,0,0,.3)">AI • Clicking</span>`;
            Object.assign(c.style, { position: "fixed", top: "0px", left: "0px", zIndex: "2147483647", pointerEvents: "none", display: "flex", alignItems: "center", transition: "transform 0.35s cubic-bezier(0.22,1,0.36,1)", transform: "translate(20px, 20px)" });
            document.documentElement.appendChild(c);
          } else {
            const lbl = c.querySelector("#__ai_cursor_lbl__");
            if (lbl) lbl.textContent = "AI • Clicking";
          }
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          await new Promise((r) => setTimeout(r, 150));
          const rect = el.getBoundingClientRect();
          const x = Math.round(rect.left + Math.min(rect.width / 2, 80));
          const y = Math.round(rect.top + rect.height / 2);
          c.style.transform = `translate(${x}px, ${y}px)`;
          await new Promise((r) => setTimeout(r, 380));
        };
        const results = {};
        const all = [...document.querySelectorAll("input, textarea, select")].filter((e) => e.type !== "hidden");
        const showKey = (label) => {
          let hud = document.getElementById("__ai_key_hud__");
          if (!hud) {
            hud = document.createElement("div");
            hud.id = "__ai_key_hud__";
            Object.assign(hud.style, { position: "fixed", bottom: "24px", left: "50%", transform: "translateX(-50%)", zIndex: "2147483647", pointerEvents: "none", display: "flex", gap: "6px", alignItems: "center", background: "rgba(17,24,39,0.92)", padding: "8px 14px", borderRadius: "12px", boxShadow: "0 8px 24px rgba(0,0,0,0.4)", border: "1px solid rgba(255,255,255,0.15)", fontFamily: "system-ui, sans-serif", transition: "opacity 0.25s" });
            document.documentElement.appendChild(hud);
          }
          hud.style.opacity = "1";
          const k = (ch) => `<span style="display:inline-block;min-width:22px;text-align:center;padding:4px 7px;background:#374151;color:#f9fafb;border-radius:6px;border-bottom:2px solid #111827;font:600 12px/1 monospace;box-shadow:inset 0 1px 0 rgba(255,255,255,0.2)">${ch === " " ? "Space" : ch.replace(/</g, "&lt;")}</span>`;
          hud.innerHTML = `<span style="color:#60a5fa;font-size:11px;font-weight:700;margin-right:4px">AI TYPING</span>` + [...label.slice(-8)].map(k).join("");
        };
        const hideKey = () => {
          const hud = document.getElementById("__ai_key_hud__");
          if (hud) { hud.style.opacity = "0"; setTimeout(() => hud.remove(), 300); }
        };
        const setVal = async (el, val) => {
          await moveCursor(el);
          const prevOutline = el.style.outline;
          el.style.outline = "2px solid #2563eb";
          el.focus();
          if (el.tagName === "SELECT") {
            const opt = [...el.options].find((o) => o.text.toLowerCase().includes(val.toLowerCase()) || o.value.toLowerCase() === val.toLowerCase());
            if (opt) el.value = opt.value;
            el.dispatchEvent(new Event("change", { bubbles: true }));
          } else if (el.type === "checkbox" || el.type === "radio") {
            const want = !/^(false|no|0|off|unchecked)$/i.test(val.trim());
            if (el.checked !== want) el.click();
          } else if (el.getAttribute("contenteditable") === "true") {
            el.innerText = val;
            el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: val }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          } else if (["date", "datetime-local", "time", "month", "week", "range", "color"].includes(el.type)) {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
            if (setter) setter.call(el, val);
            else el.value = val;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          } else if (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA") {
            // Custom dropdown button (e.g. button[aria-haspopup="listbox"] / div[role="combobox"])
            el.click();
            await new Promise((r) => setTimeout(r, 350));
            const vLow = val.toLowerCase().trim();
            const opts = [...document.querySelectorAll('[role="option"], [role="listbox"] li, [class*="option"]')].filter((o) => o.offsetParent !== null);
            const pick = opts.find((o) => (o.innerText || "").trim().toLowerCase() === vLow)
              || opts.find((o) => (o.innerText || "").trim().toLowerCase().includes(vLow));
            if (pick) pick.click();
          } else {
            const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
            const setRaw = (v) => { if (setter) setter.call(el, v); else el.value = v; };
            setRaw("");
            el.dispatchEvent(new Event("input", { bubbles: true }));
            const tokens = val.match(/\S+\s*/g) || [val];
            let cur = "";
            for (const tok of tokens) {
              cur += tok;
              showKey(tok.trim() || " ");
              setRaw(cur);
              el.dispatchEvent(new KeyboardEvent("keydown", { key: tok.slice(-1), bubbles: true }));
              el.dispatchEvent(new Event("input", { bubbles: true }));
              el.dispatchEvent(new KeyboardEvent("keyup", { key: tok.slice(-1), bubbles: true }));
              await new Promise((r) => setTimeout(r, 100 + Math.floor(Math.random() * 140)));
            }
            el.dispatchEvent(new Event("change", { bubbles: true }));
            hideKey();
          }
          await new Promise((r) => setTimeout(r, 150));
          el.style.outline = prevOutline;
        };
        for (const [key, val] of Object.entries(fieldsMap || {})) {
          let el = null;
          try { el = document.querySelector(key); } catch {}
          if (!el) {
            const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
            const q = norm(key);
            el = all.find((e) => {
              let t = [e.getAttribute("aria-label"), e.placeholder, e.name, e.id].filter(Boolean).join(" ");
              if (e.getAttribute("aria-labelledby")) {
                t += " " + e.getAttribute("aria-labelledby").split(/\s+/).map((id) => document.getElementById(id)?.innerText || "").join(" ");
              }
              if (e.id) {
                const l = document.querySelector(`label[for="${CSS.escape(e.id)}"]`);
                if (l) t += " " + l.innerText;
              }
              const pl = e.closest("label");
              if (pl) t += " " + pl.innerText;
              const gf = e.closest('[role="listitem"]')?.querySelector('[role="heading"]');
              if (gf) t += " " + gf.innerText;
              const nt = norm(t);
              return nt && nt.includes(q);
            });
          }
          if (el) {
            await setVal(el, String(val));
            results[key] = "filled";
          } else {
            // Try Google Forms radio/checkbox inside matching [role="listitem"]
            const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
            const q = norm(key);
            const v = norm(val);
            const items = [...document.querySelectorAll('[role="listitem"]')];
            const item = items.find((it) => {
              const h = it.querySelector('[role="heading"]');
              return h && norm(h.innerText).includes(q);
            });
            const opt = item && [...item.querySelectorAll('[role="radio"], [role="checkbox"]')].find((o) => {
              const lbl = norm(o.getAttribute("aria-label") || o.innerText || o.closest("label")?.innerText || "");
              return lbl === v || lbl.includes(v);
            });
            if (opt) {
              await moveCursor(opt);
              opt.click();
              results[key] = "selected";
            } else {
              results[key] = "not_found";
            }
          }
        }
        return results;
      },
        args: [p.fields || {}],
      });
      const merged = {};
      for (const f of frames || []) {
        for (const [k, v] of Object.entries(f.result || {})) {
          if (!merged[k] || merged[k] === "not_found") merged[k] = v;
        }
      }
      return merged;
    }

    case "chrome_press_key": {
      const tab = await getTargetTab(p.tabId);
      await ensureAiGroup(tab.id);
      await dbgPressKey(tab.id, p.key || "Enter");
      return { pressed: p.key || "Enter" };
    }

    case "chrome_upload": {
      const tab = await getTargetTab(p.tabId);
      await ensureAiGroup(tab.id);
      const files = Array.isArray(p.files) ? p.files : [p.filePath || p.file].filter(Boolean);
      if (!files.length) throw new Error("Missing filePath or files");
      const doc = await dbgSend(tab.id, "DOM.getDocument", { depth: -1, pierce: true });
      const sel = p.selector || 'input[type="file"]';
      const node = await dbgSend(tab.id, "DOM.querySelector", { nodeId: doc.root.nodeId, selector: sel });
      if (!node || !node.nodeId) throw new Error(`File input not found: ${sel}`);
      await dbgSend(tab.id, "DOM.setFileInputFiles", { nodeId: node.nodeId, files });
      return { uploaded: files, selector: sel };
    }

    case "chrome_clipboard_write": {
      return await runInTab(p.tabId, async (text) => {
        try {
          await navigator.clipboard.writeText(String(text ?? ""));
          return { copied: true, length: String(text ?? "").length };
        } catch {
          const ta = document.createElement("textarea");
          ta.value = String(text ?? "");
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
          return { copied: true, fallback: true, length: String(text ?? "").length };
        }
      }, [p.text ?? ""]);
    }

    case "chrome_download": {
      if (!chrome.downloads) throw new Error("downloads permission unavailable");
      const id = await chrome.downloads.download({
        url: p.url,
        filename: p.filename || undefined,
        saveAs: false,
      });
      return { downloadId: id, url: p.url };
    }

    case "chrome_network_log": {
      const limit = Number(p.limit) || 20;
      const filtered = p.tabId ? netLog.filter((n) => n.tabId === p.tabId) : netLog;
      return filtered.slice(0, limit);
    }

    case "chrome_wait_network_idle": {
      const idleMs = Number(p.idleMs) || 800;
      const end = Date.now() + (Number(p.timeoutMs) || 10000);
      while (Date.now() < end) {
        if (Date.now() - lastNetActivity >= idleMs) return { idle: true };
        await new Promise((r) => setTimeout(r, 200));
      }
      return { idle: false, timedOut: true };
    }

    case "chrome_handle_dialogs": {
      const tab = await getTargetTab(p.tabId);
      const accept = p.accept !== false;
      const promptText = p.promptText || "";
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: "MAIN",
        func: (acc, ptxt) => {
          window.__aiDialogs = window.__aiDialogs || [];
          window.alert = (m) => { window.__aiDialogs.push({ type: "alert", message: String(m) }); };
          window.confirm = (m) => { window.__aiDialogs.push({ type: "confirm", message: String(m), returned: acc }); return acc; };
          window.prompt = (m) => { window.__aiDialogs.push({ type: "prompt", message: String(m), returned: ptxt }); return acc ? ptxt : null; };
        },
        args: [accept, promptText],
      });
      return { installed: true, accept };
    }

    case "chrome_wait_for": {
      return await runInTab(p.tabId, async (text, selector, timeoutMs) => {
        const end = Date.now() + (timeoutMs || 10000);
        while (Date.now() < end) {
          if (selector && document.querySelector(selector)) return { found: true, selector };
          if (text && (document.body?.innerText || "").toLowerCase().includes(text.toLowerCase())) return { found: true, text };
          await new Promise((r) => setTimeout(r, 250));
        }
        return { found: false, timedOut: true };
      }, [p.text || "", p.selector || "", p.timeoutMs || 10000]);
    }

    case "chrome_wait_ready": {
      const tab = await getTargetTab(p.tabId);
      const end = Date.now() + (p.timeoutMs || 15000);
      while (Date.now() < end) {
        const t = await chrome.tabs.get(tab.id);
        if (t.status === "complete") return { ready: true, url: t.url, title: t.title };
        await new Promise((r) => setTimeout(r, 200));
      }
      return { ready: false, timedOut: true };
    }

    case "chrome_get_url": {
      const tab = await getTargetTab(p.tabId);
      return { tabId: tab.id, url: tab.url, title: tab.title, status: tab.status };
    }

    case "chrome_scroll": {
      return await runInTab(p.tabId, async (dir, amount) => {
        const se = document.scrollingElement || document.documentElement;
        const px = Number(amount) || 600;
        if (dir === "top") window.scrollTo({ top: 0, behavior: "smooth" });
        else if (dir === "bottom") window.scrollTo({ top: se.scrollHeight, behavior: "smooth" });
        else if (dir === "up") window.scrollBy({ top: -px, behavior: "smooth" });
        else window.scrollBy({ top: px, behavior: "smooth" });
        await new Promise((r) => setTimeout(r, 350));
        return { scrolled: dir || "down", scrollY: Math.round(window.scrollY || se.scrollTop), height: se.scrollHeight };
      }, [p.direction || "down", p.amount || 600]);
    }

    case "chrome_back": {
      const tab = await getTargetTab(p.tabId);
      try {
        await chrome.tabs.goBack(tab.id);
        return { ok: true, action: "back" };
      } catch (e) {
        return { ok: false, action: "back", reason: e.message || "No history to go back to" };
      }
    }

    case "chrome_forward": {
      const tab = await getTargetTab(p.tabId);
      try {
        await chrome.tabs.goForward(tab.id);
        return { ok: true, action: "forward" };
      } catch (e) {
        return { ok: false, action: "forward", reason: e.message || "No history to go forward to" };
      }
    }

    case "chrome_reload": {
      const tab = await getTargetTab(p.tabId);
      await chrome.tabs.reload(tab.id);
      return { ok: true, action: "reload" };
    }

    case "chrome_hover": {
      return await runInTab(p.tabId, async (selector, text) => {
        let el = selector ? document.querySelector(selector) : null;
        if (!el && text) {
          const t = text.toLowerCase().trim();
          const all = [...document.querySelectorAll("button, a, [role='button'], [role='menuitem'], li, span, div")];
          el = all.find((e) => e.offsetParent !== null && (e.innerText || "").trim().toLowerCase() === t)
            || all.find((e) => e.offsetParent !== null && (e.innerText || "").trim().toLowerCase().includes(t));
        }
        if (!el) throw new Error(`Hover target not found (selector=${selector || ""}, text=${text || ""})`);
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        await new Promise((r) => setTimeout(r, 150));
        const r = el.getBoundingClientRect();
        const x = Math.round(r.left + r.width / 2);
        const y = Math.round(r.top + r.height / 2);
        let c = document.getElementById("__ai_cursor__");
        if (!c) {
          c = document.createElement("div");
          c.id = "__ai_cursor__";
          c.innerHTML = `<svg width="34" height="34" viewBox="0 0 24 24" fill="#2563eb" stroke="#fff" stroke-width="1.6" style="filter:drop-shadow(0 3px 6px rgba(0,0,0,.35))"><path d="M4 2l16 9-7 2-3 8z"/></svg><span id="__ai_cursor_lbl__" style="background:#2563eb;color:#fff;font:700 11px/1 system-ui;padding:3px 7px;border-radius:999px;margin-left:2px;box-shadow:0 2px 6px rgba(0,0,0,.3)">AI • Hovering</span>`;
          Object.assign(c.style, { position: "fixed", top: "0px", left: "0px", zIndex: "2147483647", pointerEvents: "none", display: "flex", alignItems: "center", transition: "transform 0.35s cubic-bezier(0.22,1,0.36,1)", transform: "translate(20px, 20px)" });
          document.documentElement.appendChild(c);
        } else {
          const lbl = c.querySelector("#__ai_cursor_lbl__");
          if (lbl) lbl.textContent = "AI • Hovering";
        }
        c.style.transform = `translate(${x}px, ${y}px)`;
        await new Promise((r) => setTimeout(r, 380));
        const opts = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y };
        ["pointerover", "mouseover", "pointerenter", "mouseenter", "mousemove"].forEach((ev) => el.dispatchEvent(new MouseEvent(ev, opts)));
        return { hovered: (el.innerText || el.tagName).trim().slice(0, 80) };
      }, [p.selector || "", p.text || ""]);
    }

    case "chrome_get_selection": {
      return await runInTab(p.tabId, () => {
        const nb = document.querySelector("#t-name-box");
        const fb = document.querySelector("#t-formula-bar-input .cell-input") || document.querySelector('[aria-label="Formula bar"]');
        return { cell: nb ? nb.value.trim() : null, value: fb ? fb.innerText.trim() : null };
      });
    }

    case "chrome_read_cell": {
      return await runSheetJob(async () => {
        const tab = await getSheetTab(p.tabId);
        const ref = String(p.cell || p.ref || "").trim().toUpperCase();
        const st = ref ? await sheetGoto(tab.id, ref, p.gid) : await sheetState(tab.id);
        return { cell: st.cell, value: st.value };
      });
    }

    case "chrome_write_cell": {
      return await runSheetJob(async () => {
        const tab = await getSheetTab(p.tabId);
        const ref = String(p.cell || p.ref || "").trim().toUpperCase();
        if (!ref) throw new Error("Pass the cell to write, like I5.");
        await chrome.tabs.update(tab.id, { active: true });
        // Keep tab active inside its own window without stealing focus from other Chrome profiles/apps
        await sleep(150);
        return await sheetWrite(tab.id, ref, cleanCell(p.value), p.gid, p.overwrite);
      });
    }

    case "chrome_eval": {
      const tab = await getTargetTab(p.tabId);
      await ensureAiGroup(tab.id);
      const trimmed = String(p.code || "null").trim();
      const isTopReturn = /^\s*return\b/.test(trimmed);
      const expr = isTopReturn ? `(async () => { ${trimmed} })()` : trimmed;
      const res = await dbgSend(tab.id, "Runtime.evaluate", {
        expression: expr,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || "Eval error");
      }
      return res.result?.value ?? null;
    }

    default:
      throw new Error(`Unknown action: ${action}`);
  }
}
