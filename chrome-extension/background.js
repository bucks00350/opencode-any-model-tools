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
      const res = await fetch(`${BRIDGE_URL}/poll`, { cache: "no-store" });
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
  const glowActions = new Set(["chrome_click", "chrome_fill", "chrome_fill_form"]);
  const showGlow = glowActions.has(job.action);
  if (showGlow) await setPageGlow(job.params?.tabId, true);
  try {
    const result = await executeAction(job.action, job.params || {});
    await fetch(`${BRIDGE_URL}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: job.id, result }),
    });
  } catch (err) {
    await fetch(`${BRIDGE_URL}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: job.id, error: err.message || String(err) }),
    });
  } finally {
    if (showGlow) await setPageGlow(job.params?.tabId, false);
  }
}

async function getTargetTab(tabId) {
  if (tabId) return await chrome.tabs.get(tabId);
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab) throw new Error("No active Chrome tab found");
  return tab;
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

async function executeAction(action, p) {
  switch (action) {
    case "chrome_list_tabs": {
      const tabs = await chrome.tabs.query({});
      return tabs.map((t) => ({ id: t.id, title: t.title, url: t.url, active: t.active }));
    }

    case "chrome_open": {
      const url = /^https?:\/\//i.test(p.url) ? p.url : "https://" + p.url;
      if (p.newTab === false) {
        const tab = await getTargetTab(p.tabId);
        const updated = await chrome.tabs.update(tab.id, { url, active: true });
        await ensureAiGroup(updated.id);
        return { tabId: updated.id, url };
      }
      const created = await chrome.tabs.create({ url, active: true });
      await ensureAiGroup(created.id);
      return { tabId: created.id, url };
    }

    case "chrome_switch_tab": {
      const tab = await chrome.tabs.update(p.tabId, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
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
      return await runInTab(p.tabId, (maxLen) => {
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
          return el.placeholder || el.name || "";
        };
        const inputs = [...document.querySelectorAll("input, textarea, select")]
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
        const buttons = [...document.querySelectorAll("button, a, [role='button'], [role='radio'], [role='checkbox'], input[type='submit']")]
          .filter((el) => el.offsetParent !== null && (el.innerText || el.value || el.getAttribute("aria-label")))
          .slice(0, 60)
          .map((el) => ({
            tag: el.tagName.toLowerCase(),
            text: (el.innerText || el.value || el.getAttribute("aria-label") || "").trim().slice(0, 60),
            href: el.href || undefined,
            selector: cssPath(el),
          }));
        return {
          title: document.title,
          url: location.href,
          ready: document.readyState === "complete",
          text: (document.body?.innerText || "").slice(0, maxLen || 6000),
          inputs,
          buttons,
        };
      }, [p.maxTextLength || 6000]);
    }

    case "chrome_click": {
      return await runInTab(p.tabId, async (selector, text) => {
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
          const x = Math.round(rect.left + rect.width / 2);
          const y = Math.round(rect.top + rect.height / 2);
          c.style.transform = `translate(${x}px, ${y}px)`;
          await new Promise((r) => setTimeout(r, 380));
          const rip = document.createElement("div");
          Object.assign(rip.style, { position: "fixed", left: `${x - 14}px`, top: `${y - 14}px`, width: "28px", height: "28px", borderRadius: "50%", border: "3px solid #2563eb", zIndex: "2147483646", pointerEvents: "none", transition: "transform 0.35s ease-out, opacity 0.35s ease-out", transform: "scale(0.4)", opacity: "1" });
          document.documentElement.appendChild(rip);
          requestAnimationFrame(() => { rip.style.transform = "scale(1.6)"; rip.style.opacity = "0"; });
          setTimeout(() => rip.remove(), 380);
        };
        let el = selector ? document.querySelector(selector) : null;
        if (!el && text) {
          const t = text.toLowerCase().trim();
          const primary = [...document.querySelectorAll("button, a, [role='button'], [role='radio'], [role='checkbox'], input[type='submit']")];
          const fallback = [...document.querySelectorAll("label, span, div")];
          el = primary.find((e) => e.offsetParent !== null && (e.innerText || e.value || "").trim().toLowerCase() === t)
            || primary.find((e) => e.offsetParent !== null && (e.innerText || e.value || "").trim().toLowerCase().includes(t))
            || fallback.find((e) => e.offsetParent !== null && (e.innerText || e.value || "").trim().toLowerCase() === t)
            || fallback.find((e) => e.offsetParent !== null && (e.innerText || e.value || "").trim().toLowerCase().includes(t));
        }
        if (!el) throw new Error(`Element not found (selector=${selector || ""}, text=${text || ""})`);
        await moveCursor(el);
        const r = el.getBoundingClientRect();
        const opts = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
        ["pointerdown", "mousedown", "pointerup", "mouseup", "click"].forEach((ev) => el.dispatchEvent(new MouseEvent(ev, opts)));
        el.click();
        return { clicked: (el.innerText || el.value || el.tagName).trim().slice(0, 80) };
      }, [p.selector || "", p.text || ""]);
    }

    case "chrome_fill": {
      return await runInTab(p.tabId, async (selector, label, value) => {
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
        const findField = (sel, lbl) => {
          if (sel) {
            const direct = document.querySelector(sel);
            if (direct) return direct;
          }
          const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
          const q = norm(lbl || sel || "");
          const fields = [...document.querySelectorAll("input, textarea, select")].filter((e) => e.type !== "hidden");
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
            if (nt && (nt.includes(q) || q.includes(nt))) return el;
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
          el.blur();
        };
        const el = findField(selector, label);
        if (!el) throw new Error(`Field not found (selector=${selector || ""}, label=${label || ""})`);
        await setVal(el, String(value));
        return { filled: label || selector, tag: el.tagName.toLowerCase() };
      }, [p.selector || "", p.label || "", p.value ?? ""]);
    }

    case "chrome_fill_form": {
      return await runInTab(p.tabId, async (fieldsMap) => {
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
              return nt && (nt.includes(q) || q.includes(nt));
            });
          }
          if (el) {
            await setVal(el, String(val));
            results[key] = "filled";
          } else {
            results[key] = "not_found";
          }
        }
        return results;
      }, [p.fields || {}]);
    }

    case "chrome_press_key": {
      return await runInTab(p.tabId, (combo) => {
        const parts = String(combo || "Enter").split("+").map((s) => s.trim());
        const key = parts.pop() || "Enter";
        const mods = new Set(parts.map((m) => m.toLowerCase()));
        const opts = {
          key,
          bubbles: true,
          cancelable: true,
          ctrlKey: mods.has("control") || mods.has("ctrl"),
          shiftKey: mods.has("shift"),
          altKey: mods.has("alt"),
          metaKey: mods.has("meta") || mods.has("cmd") || mods.has("command"),
        };
        const target = document.activeElement || document.body;
        target.dispatchEvent(new KeyboardEvent("keydown", opts));
        target.dispatchEvent(new KeyboardEvent("keyup", opts));
        if (key === "Enter" && !opts.ctrlKey && !opts.shiftKey && target.form) target.form.requestSubmit();
        return { pressed: combo };
      }, [p.key || "Enter"]);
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
      return await runInTab(p.tabId, (dir, amount) => {
        const px = Number(amount) || 600;
        if (dir === "top") window.scrollTo({ top: 0, behavior: "smooth" });
        else if (dir === "bottom") window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
        else if (dir === "up") window.scrollBy({ top: -px, behavior: "smooth" });
        else window.scrollBy({ top: px, behavior: "smooth" });
        return { scrolled: dir || "down", scrollY: Math.round(window.scrollY), height: document.body.scrollHeight };
      }, [p.direction || "down", p.amount || 600]);
    }

    case "chrome_back": {
      const tab = await getTargetTab(p.tabId);
      await chrome.tabs.goBack(tab.id);
      return { ok: true, action: "back" };
    }

    case "chrome_forward": {
      const tab = await getTargetTab(p.tabId);
      await chrome.tabs.goForward(tab.id);
      return { ok: true, action: "forward" };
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
      return await runInTab(p.tabId, async (ref) => {
        const nb = document.querySelector("#t-name-box");
        if (!nb) throw new Error("Google Sheets Name Box (#t-name-box) not found on this tab");
        if (ref) {
          nb.focus();
          nb.value = ref;
          nb.dispatchEvent(new Event("input", { bubbles: true }));
          nb.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, which: 13, bubbles: true }));
          await new Promise((r) => setTimeout(r, 250));
        }
        const fb = document.querySelector("#t-formula-bar-input .cell-input") || document.querySelector('[aria-label="Formula bar"]');
        return { cell: nb.value.trim(), value: fb ? fb.innerText.trim() : "" };
      }, [p.cell || p.ref || ""]);
    }

    case "chrome_write_cell": {
      return await runInTab(p.tabId, async (ref, val) => {
        const nb = document.querySelector("#t-name-box");
        if (!nb) throw new Error("Google Sheets Name Box (#t-name-box) not found on this tab");
        if (ref) {
          nb.focus();
          nb.value = ref;
          nb.dispatchEvent(new Event("input", { bubbles: true }));
          nb.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, which: 13, bubbles: true }));
          await new Promise((r) => setTimeout(r, 250));
        }
        const fb = document.querySelector("#t-formula-bar-input .cell-input") || document.querySelector('[aria-label="Formula bar"]');
        if (!fb) throw new Error("Google Sheets Formula Bar not found");
        fb.focus();
        fb.innerText = String(val ?? "");
        fb.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: String(val ?? "") }));
        await new Promise((r) => setTimeout(r, 120));
        fb.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, which: 13, bubbles: true }));
        await new Promise((r) => setTimeout(r, 200));
        return { cell: nb.value.trim(), written: String(val ?? "") };
      }, [p.cell || p.ref || "", p.value ?? ""]);
    }

    case "chrome_eval": {
      const tab = await getTargetTab(p.tabId);
      await ensureAiGroup(tab.id);
      const res = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: "MAIN",
        func: async (code) => {
          try {
            const trimmed = String(code || "").trim();
            const hasReturn = /\breturn\b/.test(trimmed);
            const fn = new Function(hasReturn ? `return (async () => { ${trimmed} })()` : `return (async () => { return (${trimmed}); })()`);
            const val = await fn();
            return val === undefined ? null : val;
          } catch (e) {
            return { __evalError: e.message || String(e) };
          }
        },
        args: [p.code || "null"],
      });
      const out = res?.[0]?.result;
      if (out && typeof out === "object" && out.__evalError) {
        throw new Error(out.__evalError);
      }
      return out;
    }

    default:
      throw new Error(`Unknown action: ${action}`);
  }
}
