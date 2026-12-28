(() => {
  "use strict";

  const state = {
    entries: [],
    settings: {
      theme: "light",
      daily_goal: 8.0,
      widget_pinned: true,
      widget_compact: false,
      assignees: [],
      work_items: [],
      handler: "",
      last_assignee: "",
    },
  };

  const $ = (id) => document.getElementById(id);

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function toISODate(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function todayISO() {
    return toISODate(new Date());
  }

  function offsetDateISO(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return toISODate(d);
  }

  function formatHours(val) {
    const n = Math.round((Number(val) || 0) * 100) / 100;
    return String(n);
  }

  function extractRedmine(text) {
    const matches = [];
    const re = /(#\d{5})\d*/g;
    let m;
    while ((m = re.exec(String(text || ""))) !== null) {
      if (!matches.includes(m[1])) matches.push(m[1]);
    }
    return matches.join(" ");
  }

  const CN_DIGITS = {
    零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 兩: 2,
    三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
  };

  function cnToNum(token) {
    const t = String(token || "").trim();
    if (!t) return null;
    if (t === "半") return 0.5;
    if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
    if (t.includes("点")) {
      const [l, r] = t.split("点", 2);
      const intPart = l ? cnToNum(l) : 0;
      if (intPart === null) return null;
      let frac = "";
      for (const ch of r) {
        if (!(ch in CN_DIGITS)) return null;
        frac += String(CN_DIGITS[ch]);
      }
      if (!frac) return null;
      return Number(`${intPart}.${frac}`);
    }
    if (t in CN_DIGITS) return CN_DIGITS[t];
    if (t.includes("十")) {
      const [l, r] = t.split("十", 2);
      const tens = l === "" ? 1 : CN_DIGITS[l];
      const ones = r === "" ? 0 : CN_DIGITS[r];
      if (tens !== undefined && ones !== undefined) return tens * 10 + ones;
    }
    return null;
  }

  function parseHoursInput(raw) {
    const s = String(raw || "")
      .trim()
      .toLowerCase()
      .replace(/[，。]/g, ".")
      .replace(/\s+/g, "");
    if (!s) return null;

    let val = null;
    const plain = s.replace(/(个小时|小时|时|hours?|hrs?|h)$/, "");
    if (/^\d+(\.\d+)?$/.test(plain)) val = Number(plain);

    if (val === null) {
      const mHalf = s.match(/^(.+?)个半(?:小时|时)?$/);
      if (mHalf) {
        const base = cnToNum(mHalf[1]);
        if (base !== null) val = base + 0.5;
      }
    }
    if (val === null) {
      const mHM = s.match(/^(.+?)(?:个小时|小时|时)(?:零)?(.+?)(?:分钟|分)?$/);
      if (mHM) {
        const hPart = cnToNum(mHM[1]);
        if (hPart !== null) {
          if (mHM[2] === "半") val = hPart + 0.5;
          else {
            const mPart = cnToNum(mHM[2]);
            if (mPart !== null) val = hPart + mPart / 60;
          }
        }
      }
    }
    if (val === null) {
      const mMin = s.match(/^(.+?)(?:分钟|分|mins?|m)$/);
      if (mMin) {
        const mPart = cnToNum(mMin[1]);
        if (mPart !== null) val = mPart / 60;
      }
    }
    if (val === null) {
      const mCn = s.match(/^(.+?)(?:个小时|小时|时)?$/);
      if (mCn) val = cnToNum(mCn[1]);
    }
    if (val === null || Number.isNaN(val) || val <= 0 || val > 24) return null;
    return Math.round(val * 100) / 100;
  }

  function escapeHtml(text) {
    return String(text ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  let toastTimer = null;
  function showToast(msg, isError = false) {
    const el = $("wToast");
    el.textContent = msg;
    el.classList.toggle("error", isError);
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2000);
  }

  async function api(path, options = {}) {
    const res = await fetch(path, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
    return data;
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme === "dark" ? "dark" : "light");
  }

  function render() {
    const today = todayISO();
    const goal = Number(state.settings.daily_goal || 8);
    const todayEntries = state.entries.filter((e) => (e.start_date || e.date) === today);
    const todayHours = todayEntries.reduce((s, e) => s + Number(e.hours || 0), 0);
    const pct = goal > 0 ? Math.min(100, Math.round((todayHours / goal) * 100)) : 0;

    $("wTodayHours").textContent = formatHours(todayHours);
    $("wGoalText").textContent = `/ ${formatHours(goal)}h`;
    $("wProgressFill").style.width = `${pct}%`;

    const pinned = Boolean(state.settings.widget_pinned);
    const compact = Boolean(state.settings.widget_compact);
    $("wPinBtn").classList.toggle("active", pinned);
    $("wPinBtn").setAttribute("aria-pressed", String(pinned));
    $("wPinStatus").textContent = pinned ? "置顶悬浮中" : "普通窗口";
    $("wPinStatus").classList.toggle("unpinned", !pinned);
    $("widgetShell").classList.toggle("compact", compact);

    // Sync 作業項目 strict dropdown from settings.work_items
    const wiSelect = $("wWorkItem");
    const prevWi = wiSelect.value;
    const wiOptions = Array.isArray(state.settings.work_items) ? state.settings.work_items : [];
    wiSelect.innerHTML = [
      `<option value="">作業項目</option>`,
      ...wiOptions.map((item) => `<option value="${escapeHtml(item)}">${escapeHtml(item)}</option>`),
    ].join("");
    wiSelect.value = wiOptions.includes(prevWi) ? prevWi : "";

    // Handler label
    const handler = state.settings.handler || "";
    $("wHandlerPill").textContent = handler ? `対応者: ${handler}` : "";

    // Recent autocomplete datalist
    const seen = new Set();
    const recentOpts = [];
    for (let i = state.entries.length - 1; i >= 0 && recentOpts.length < 15; i--) {
      const c = state.entries[i].content;
      if (c && !seen.has(c)) {
        seen.add(c);
        recentOpts.push(c);
      }
    }
    $("wRecentList").innerHTML = recentOpts
      .map((c) => `<option value="${escapeHtml(c)}"></option>`)
      .join("");

    // Today's list
    $("wRecentTitle").textContent = `今日已记录 (${todayEntries.length} 条)`;
    const ul = $("wRecentListUl");
    if (todayEntries.length === 0) {
      ul.innerHTML = `<li class="w-empty">今天还没有记录，选择 担当者 与内容按回车快速追加</li>`;
    } else {
      ul.innerHTML = todayEntries
        .slice()
        .reverse()
        .slice(0, 6)
        .map((e) => {
          const idAttr = escapeHtml(e.id);
          const assigneeTag = e.assignee
            ? `<span class="w-item-assignee" title="担当者: ${escapeHtml(e.assignee)}">${escapeHtml(e.assignee)}</span>`
            : "";
          const wiTag = e.work_item
            ? `<span class="w-item-wi" title="作業項目: ${escapeHtml(e.work_item)}">${escapeHtml(e.work_item)}</span>`
            : "";
          const rmTag = e.redmine
            ? `<span class="w-item-rm mono">${escapeHtml(e.redmine)}</span>`
            : "";
          return `
            <li class="w-item" data-id="${idAttr}">
              <span class="w-item-hours mono">${escapeHtml(formatHours(e.hours))}h</span>
              ${assigneeTag}
              ${wiTag}
              ${rmTag}
              <span class="w-item-text" data-reuse="${idAttr}" title="${escapeHtml(e.content)}（点击复用）">${escapeHtml(e.content)}</span>
              <button type="button" class="w-item-del" data-del="${idAttr}" title="删除">&times;</button>
            </li>`;
        })
        .join("");
    }
  }

  async function loadState(applyWin = false) {
    try {
      const data = await api("/api/state");
      state.entries = data.entries || [];
      state.settings = { ...state.settings, ...(data.settings || {}) };
      if (!$("wAssignee").value && state.settings.last_assignee) {
        $("wAssignee").value = state.settings.last_assignee;
      }
      applyTheme(state.settings.theme);
      render();
      if (applyWin && !window.location.search.includes("nosse=1")) {
        api("/api/widget/window", {
          method: "POST",
          body: JSON.stringify({
            topmost: Boolean(state.settings.widget_pinned),
            compact: Boolean(state.settings.widget_compact),
          }),
        }).catch(() => {});
      }
    } catch (err) {
      showToast(err.message || "同步失败", true);
    }
  }

  function updateRedmineHint() {
    const rm = extractRedmine($("wContent").value);
    const el = $("wRedmineHint");
    if (rm) {
      el.textContent = rm;
      el.classList.remove("hidden");
    } else {
      el.classList.add("hidden");
    }
  }

  function closeAssigneeMenu() {
    $("wAssigneeMenu").classList.add("hidden");
  }

  function openAssigneeMenu({ showAll = true } = {}) {
    const inp = $("wAssignee");
    const menu = $("wAssigneeMenu");
    const options = Array.isArray(state.settings.assignees) ? state.settings.assignees : [];
    const curVal = inp.value.trim();
    const q = showAll ? "" : curVal.toLowerCase();
    const filtered = q ? options.filter((o) => o.toLowerCase().includes(q)) : options;

    if (options.length === 0) {
      menu.innerHTML = `<div class="w-combo-empty">可在主界面「设置」预设 担当者，或直接手动输入</div>`;
    } else if (filtered.length === 0) {
      menu.innerHTML = `<div class="w-combo-empty">无匹配项，可直接手动输入</div>`;
    } else {
      menu.innerHTML = filtered
        .map((name) => {
          const isSel = name === curVal;
          return `
            <button type="button" class="w-combo-opt ${isSel ? "selected" : ""}" data-w-assignee="${escapeHtml(name)}">
              <span>${escapeHtml(name)}</span>
              ${isSel ? "<span>✓</span>" : ""}
            </button>`;
        })
        .join("");
    }

    const rect = inp.getBoundingClientRect();
    const width = Math.max(rect.width, 136);
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const estH = Math.min(170, Math.max(44, filtered.length * 32 + 10));
    const top = spaceBelow >= estH ? rect.bottom + 4 : Math.max(6, rect.top - estH - 4);
    const left = Math.min(window.innerWidth - width - 6, Math.max(6, rect.left));

    menu.style.width = `${width}px`;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    menu.classList.remove("hidden");
  }

  // ---------- Events ----------
  function bindEvents() {
    $("wDate").value = todayISO();

    $("wAssigneeToggleBtn").addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (!$("wAssigneeMenu").classList.contains("hidden")) {
        closeAssigneeMenu();
      } else {
        $("wAssignee").focus();
        openAssigneeMenu({ showAll: true });
      }
    });

    $("wAssignee").addEventListener("input", () => openAssigneeMenu({ showAll: false }));

    $("wAssigneeMenu").addEventListener("mousedown", (ev) => ev.preventDefault());
    $("wAssigneeMenu").addEventListener("click", (ev) => {
      const opt = ev.target.closest("[data-w-assignee]");
      if (!opt) return;
      $("wAssignee").value = opt.getAttribute("data-w-assignee");
      closeAssigneeMenu();
      $("wContent").focus();
    });

    document.addEventListener("click", (ev) => {
      if (!ev.target.closest("#wAssigneeMenu") && !ev.target.closest(".w-assignee-wrap")) {
        closeAssigneeMenu();
      }
    });

    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") closeAssigneeMenu();
    });

    $("wTodayBtn").addEventListener("click", () => {
      $("wDate").value = todayISO();
    });

    $("wYesterdayBtn").addEventListener("click", () => {
      $("wDate").value = offsetDateISO(-1);
    });

    $("wContent").addEventListener("input", updateRedmineHint);

    $("wQuickChips").addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-h]");
      if (!btn) return;
      $("wHours").value = btn.getAttribute("data-h");
      $("wQuickChips").querySelectorAll("[data-h]").forEach((c) => c.classList.remove("active"));
      btn.classList.add("active");
      $("wContent").focus();
    });

    $("wForm").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const date = $("wDate").value;
      const hours = parseHoursInput($("wHours").value);
      const assignee = $("wAssignee").value.trim();
      const workItem = $("wWorkItem").value;
      const content = $("wContent").value.trim();
      if (!date || !content) return;
      if (hours === null) {
        showToast("请输入有效工数（如 2、1.5 或 两小时）", true);
        $("wHours").focus();
        return;
      }

      const submitBtn = $("wSubmitBtn");
      submitBtn.disabled = true;
      try {
        const res = await api("/api/entries", {
          method: "POST",
          body: JSON.stringify({
            start_date: date,
            end_date: date,
            assignee,
            work_item: workItem,
            hours,
            content,
          }),
        });
        state.entries = res.entries;
        $("wHours").value = formatHours(hours);
        $("wContent").value = "";
        updateRedmineHint();
        $("wQuickChips").querySelectorAll("[data-h]").forEach((c) => c.classList.remove("active"));
        render();
        showToast(`已追加 ${formatHours(hours)} 小时`);
        $("wContent").focus();
      } catch (err) {
        showToast(err.message || "保存失败", true);
      } finally {
        submitBtn.disabled = false;
      }
    });

    // Recent list click: reuse or delete
    $("wRecentListUl").addEventListener("click", async (ev) => {
      const delBtn = ev.target.closest("[data-del]");
      if (delBtn) {
        const id = delBtn.getAttribute("data-del");
        const entry = state.entries.find((e) => e.id === id);
        if (!entry) return;
        try {
          const res = await api(`/api/entries/${encodeURIComponent(entry.month)}/${entry.row_index}`, {
            method: "DELETE",
          });
          state.entries = res.entries;
          render();
          showToast("已删除该条记录");
        } catch (err) {
          showToast(err.message || "删除失败", true);
        }
        return;
      }

      const reuseEl = ev.target.closest("[data-reuse]");
      if (reuseEl) {
        const id = reuseEl.getAttribute("data-reuse");
        const entry = state.entries.find((e) => e.id === id);
        if (entry) {
          $("wHours").value = formatHours(entry.hours);
          if (entry.assignee) $("wAssignee").value = entry.assignee;
          if (entry.work_item) {
            const wiOptions = Array.isArray(state.settings.work_items) ? state.settings.work_items : [];
            if (wiOptions.includes(entry.work_item)) $("wWorkItem").value = entry.work_item;
          }
          $("wContent").value = entry.content;
          updateRedmineHint();
          $("wContent").focus();
          showToast("已填充到输入框");
        }
      }
    });

    // Pin toggle (Always-On-Top)
    $("wPinBtn").addEventListener("click", async () => {
      const next = !state.settings.widget_pinned;
      state.settings.widget_pinned = next;
      render();
      try {
        await api("/api/widget/window", {
          method: "POST",
          body: JSON.stringify({ topmost: next }),
        });
        showToast(next ? "已置顶悬浮" : "已取消置顶");
      } catch (err) {
        showToast(err.message || "切换置顶失败", true);
      }
    });

    // Compact / Expanded toggle
    $("wCompactBtn").addEventListener("click", async () => {
      const next = !state.settings.widget_compact;
      state.settings.widget_compact = next;
      render();
      try {
        await api("/api/widget/window", {
          method: "POST",
          body: JSON.stringify({ compact: next }),
        });
      } catch (_) {}
    });

    // Theme toggle
    $("wThemeBtn").addEventListener("click", async () => {
      const next = state.settings.theme === "dark" ? "light" : "dark";
      state.settings.theme = next;
      applyTheme(next);
      try {
        await api("/api/settings", {
          method: "POST",
          body: JSON.stringify({ theme: next }),
        });
      } catch (_) {}
    });

    // Open full main dashboard
    $("wOpenMainBtn").addEventListener("click", () => {
      api("/api/main/open", { method: "POST" }).catch((err) => showToast(err.message, true));
    });
  }

  // ---------- Live SSE Sync ----------
  function connectSSE() {
    if (window.location.search.includes("nosse=1")) return;
    try {
      const es = new EventSource("/api/events");
      es.addEventListener("changed", () => {
        loadState(false);
      });
    } catch (_) {}
  }

  function init() {
    bindEvents();
    connectSSE();
    loadState(true);
    setTimeout(() => $("wContent").focus(), 120);
  }

  init();
})();
