// Universal AI Chrome Bridge - Background Service Worker (MV3)
const BRIDGE_URL = "http://127.0.0.1:4142";
let polling = false;
let paused = false;

chrome.storage.local.get(["paused"], (d) => {
  paused = !!d.paused;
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
  }
}

async function getTargetTab(tabId) {
  if (tabId) return await chrome.tabs.get(tabId);
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab) throw new Error("No active Chrome tab found");
  return tab;
}

async function runInTab(tabId, func, args = []) {
  const tab = await getTargetTab(tabId);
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
        return { tabId: updated.id, url };
      }
      const created = await chrome.tabs.create({ url, active: true });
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
          text: (document.body?.innerText || "").slice(0, maxLen || 6000),
          inputs,
          buttons,
        };
      }, [p.maxTextLength || 6000]);
    }

    case "chrome_click": {
      return await runInTab(p.tabId, (selector, text) => {
        let el = selector ? document.querySelector(selector) : null;
        if (!el && text) {
          const t = text.toLowerCase().trim();
          const all = [...document.querySelectorAll("button, a, [role='button'], input[type='submit'], label, span, div")];
          el = all.find((e) => e.offsetParent !== null && (e.innerText || e.value || "").trim().toLowerCase() === t)
            || all.find((e) => e.offsetParent !== null && (e.innerText || e.value || "").trim().toLowerCase().includes(t));
        }
        if (!el) throw new Error(`Element not found (selector=${selector || ""}, text=${text || ""})`);
        el.scrollIntoView({ behavior: "instant", block: "center" });
        el.click();
        return { clicked: (el.innerText || el.value || el.tagName).trim().slice(0, 80) };
      }, [p.selector || "", p.text || ""]);
    }

    case "chrome_fill": {
      return await runInTab(p.tabId, (selector, label, value) => {
        const findField = (sel, lbl) => {
          if (sel) {
            const direct = document.querySelector(sel);
            if (direct) return direct;
          }
          const q = (lbl || sel || "").toLowerCase().trim();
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
            if (text.toLowerCase().includes(q)) return el;
          }
          return null;
        };
        const setVal = (el, val) => {
          el.scrollIntoView({ behavior: "instant", block: "center" });
          el.focus();
          if (el.tagName === "SELECT") {
            const opt = [...el.options].find((o) => o.text.toLowerCase().includes(val.toLowerCase()) || o.value.toLowerCase() === val.toLowerCase());
            if (opt) el.value = opt.value;
          } else {
            const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
            if (setter) setter.call(el, val);
            else el.value = val;
          }
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          el.blur();
        };
        const el = findField(selector, label);
        if (!el) throw new Error(`Field not found (selector=${selector || ""}, label=${label || ""})`);
        setVal(el, String(value));
        return { filled: label || selector, tag: el.tagName.toLowerCase() };
      }, [p.selector || "", p.label || "", p.value ?? ""]);
    }

    case "chrome_fill_form": {
      return await runInTab(p.tabId, (fieldsMap) => {
        const results = {};
        const all = [...document.querySelectorAll("input, textarea, select")].filter((e) => e.type !== "hidden");
        const setVal = (el, val) => {
          el.focus();
          if (el.tagName === "SELECT") {
            const opt = [...el.options].find((o) => o.text.toLowerCase().includes(val.toLowerCase()) || o.value.toLowerCase() === val.toLowerCase());
            if (opt) el.value = opt.value;
          } else {
            const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
            if (setter) setter.call(el, val);
            else el.value = val;
          }
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        };
        for (const [key, val] of Object.entries(fieldsMap || {})) {
          let el = null;
          try { el = document.querySelector(key); } catch {}
          if (!el) {
            const q = key.toLowerCase().trim();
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
              return t.toLowerCase().includes(q);
            });
          }
          if (el) {
            setVal(el, String(val));
            results[key] = "filled";
          } else {
            results[key] = "not_found";
          }
        }
        return results;
      }, [p.fields || {}]);
    }

    case "chrome_press_key": {
      return await runInTab(p.tabId, (key) => {
        const target = document.activeElement || document.body;
        target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
        target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
        if (key === "Enter" && target.form) target.form.requestSubmit();
        return { pressed: key };
      }, [p.key || "Enter"]);
    }

    case "chrome_eval": {
      return await runInTab(p.tabId, (code) => {
        return eval(code);
      }, [p.code || "null"]);
    }

    default:
      throw new Error(`Unknown action: ${action}`);
  }
}
