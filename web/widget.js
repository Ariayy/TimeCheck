(() => {
  "use strict";

  const state = {
    entries: [],
    settings: {
      theme: "light",
      daily_goal: 8.0,
      widget_pinned: true,
      widget_compact: false,
    },
  };

  const timer = {
    running: false,
    startedAt: 0,
    accumulatedMs: 0,
    rafId: null,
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

  function escapeHtml(text) {
    return String(text)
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
    const todayEntries = state.entries.filter((e) => e.date === today);
    const todayHours = todayEntries.reduce((s, e) => s + Number(e.hours || 0), 0);
    const pct = goal > 0 ? Math.min(100, Math.round((todayHours / goal) * 100)) : 0;

    $("wTodayHours").textContent = formatHours(todayHours);
    $("wGoalText").textContent = `/ ${formatHours(goal)}h`;
    $("wProgressFill").style.width = `${pct}%`;

    // Pin & compact UI state
    const pinned = Boolean(state.settings.widget_pinned);
    const compact = Boolean(state.settings.widget_compact);
    $("wPinBtn").classList.toggle("active", pinned);
    $("wPinBtn").setAttribute("aria-pressed", String(pinned));
    $("wPinStatus").textContent = pinned ? "置顶悬浮中" : "普通窗口";
    $("wPinStatus").classList.toggle("unpinned", !pinned);
    $("widgetShell").classList.toggle("compact", compact);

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
      ul.innerHTML = `<li class="w-empty">今天还没有记录，输入内容按回车即可快速追加</li>`;
    } else {
      ul.innerHTML = todayEntries
        .slice()
        .reverse()
        .slice(0, 6)
        .map(
          (e) => `
          <li class="w-item" data-id="${e.id}">
            <span class="w-item-hours mono">${escapeHtml(formatHours(e.hours))}h</span>
            <span class="w-item-text" data-reuse="${e.id}" title="${escapeHtml(e.content)}（点击复用）">${escapeHtml(e.content)}</span>
            <button type="button" class="w-item-del" data-del="${e.id}" title="删除">&times;</button>
          </li>`
        )
        .join("");
    }
  }

  async function loadState(applyWin = false) {
    try {
      const data = await api("/api/state");
      state.entries = data.entries || [];
      state.settings = { ...state.settings, ...(data.settings || {}) };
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

  // ---------- Mini Timer ----------
  function getElapsedMs() {
    return timer.accumulatedMs + (timer.running ? Date.now() - timer.startedAt : 0);
  }

  function formatMiniClock(ms) {
    const sec = Math.floor(ms / 1000);
    const hh = Math.floor(sec / 3600);
    const mm = Math.floor((sec % 3600) / 60);
    const ss = sec % 60;
    return hh > 0 ? `${hh}:${pad2(mm)}:${pad2(ss)}` : `${pad2(mm)}:${pad2(ss)}`;
  }

  function tick() {
    $("wTimerText").textContent = formatMiniClock(getElapsedMs());
    if (timer.running) timer.rafId = requestAnimationFrame(tick);
  }

  function initTimer() {
    const btn = $("wTimerBtn");
    const fillBtn = $("wFillTimerBtn");

    btn.addEventListener("click", () => {
      if (timer.running) {
        timer.accumulatedMs += Date.now() - timer.startedAt;
        timer.running = false;
        if (timer.rafId) cancelAnimationFrame(timer.rafId);
      } else {
        timer.startedAt = Date.now();
        timer.running = true;
        tick();
      }
      const elapsed = getElapsedMs();
      btn.classList.toggle("running", timer.running);
      fillBtn.classList.toggle("hidden", elapsed === 0);
      if (elapsed === 0) $("wTimerText").textContent = "计时";
    });

    btn.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      timer.running = false;
      timer.accumulatedMs = 0;
      if (timer.rafId) cancelAnimationFrame(timer.rafId);
      btn.classList.remove("running");
      $("wTimerText").textContent = "计时";
      fillBtn.classList.add("hidden");
      showToast("计时器已重置");
    });

    fillBtn.addEventListener("click", () => {
      const rawH = getElapsedMs() / 3_600_000;
      const snapped = Math.max(0.25, Math.round(rawH * 4) / 4);
      $("wHours").value = formatHours(snapped);
      $("wContent").focus();
      showToast(`已填入 ${formatHours(snapped)} 小时`);
    });
  }

  // ---------- Events ----------
  function bindEvents() {
    $("wDate").value = todayISO();

    $("wTodayBtn").addEventListener("click", () => {
      $("wDate").value = todayISO();
    });

    $("wYesterdayBtn").addEventListener("click", () => {
      $("wDate").value = offsetDateISO(-1);
    });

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
      const hours = Number($("wHours").value);
      const content = $("wContent").value.trim();
      if (!date || !(hours > 0) || !content) return;

      const submitBtn = $("wSubmitBtn");
      submitBtn.disabled = true;
      try {
        const res = await api("/api/entries", {
          method: "POST",
          body: JSON.stringify({ date, hours, content }),
        });
        state.entries = res.entries;
        $("wContent").value = "";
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
        const id = Number(delBtn.getAttribute("data-del"));
        try {
          const res = await api(`/api/entries/${id}`, { method: "DELETE" });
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
        const id = Number(reuseEl.getAttribute("data-reuse"));
        const entry = state.entries.find((e) => e.id === id);
        if (entry) {
          $("wHours").value = formatHours(entry.hours);
          $("wContent").value = entry.content;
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
    initTimer();
    bindEvents();
    connectSSE();
    loadState(true);
    setTimeout(() => $("wContent").focus(), 120);
  }

  init();
})();
