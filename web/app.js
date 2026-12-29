(() => {
  "use strict";

  const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

  const state = {
    entries: [],
    months: [],
    currentMonth: "",
    settings: {
      theme: "light",
      daily_goal: 8.0,
      assignees: [],
      work_items: [],
      handler: "",
      last_assignee: "",
      startup_mode: "main",
    },
    startup: { enabled: false, shortcut_path: "", startup_dir: "" },
    backups: [],
    csvPath: "",
    dataDir: "",
    range: "month",
    selectedDate: null,
    search: "",
    sortDesc: true,
    calYear: new Date().getFullYear(),
    calMonth: new Date().getMonth(),
    exportMonth: "",
  };

  const $ = (id) => document.getElementById(id);

  // ---------- Date & Format Utilities ----------
  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function toISODate(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function parseISODate(str) {
    const [y, m, d] = String(str || "").split("-").map(Number);
    return new Date(y || 2026, (m || 1) - 1, d || 1);
  }

  function todayISO() {
    return toISODate(new Date());
  }

  function currentMonthISO() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  }

  function offsetDateISO(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return toISODate(d);
  }

  function getMondayISO(refDate = new Date()) {
    const d = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate());
    const day = d.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + diff);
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

  function formatSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  function escapeHtml(text) {
    return String(text ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // ---------- Toast ----------
  function showToast(message, type = "info") {
    const container = $("toastContainer");
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transform = "translateY(8px)";
      el.style.transition = "all 0.2s ease";
      setTimeout(() => el.remove(), 210);
    }, 2400);
  }

  // ---------- API Layer ----------
  async function api(path, options = {}) {
    const res = await fetch(path, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
    return data;
  }

  async function loadState(silent = false) {
    try {
      const data = await api("/api/state");
      state.entries = data.entries || [];
      state.months = data.months || [];
      state.currentMonth = data.current_month || currentMonthISO();
      state.settings = { ...state.settings, ...(data.settings || {}) };
      state.startup = data.startup || state.startup;
      state.backups = data.backups || [];
      state.csvPath = data.csv_path || "";
      state.dataDir = data.data_dir || "";
      if (!state.exportMonth) {
        state.exportMonth = state.currentMonth;
        $("exportMonthInput").value = state.exportMonth;
      }
      if (!$("inputAssignee").value && state.settings.last_assignee) {
        $("inputAssignee").value = state.settings.last_assignee;
      }
      applyTheme(state.settings.theme || "light");
      renderAll();
      if (!silent) showToast("已同步本地月度 CSV 数据", "success");
    } catch (err) {
      showToast(err.message || "加载数据失败", "error");
    }
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme === "dark" ? "dark" : "light");
  }

  // ---------- Aggregation ----------
  function groupHoursByDate(entries) {
    const map = new Map();
    for (const e of entries) {
      const d = e.start_date || e.date;
      map.set(d, Math.round(((map.get(d) || 0) + Number(e.hours || 0)) * 100) / 100);
    }
    return map;
  }

  function getFilteredEntries() {
    const today = todayISO();
    const weekStart = getMondayISO();
    const activeMonth = state.exportMonth || currentMonthISO();
    const q = state.search.trim().toLowerCase();

    const list = state.entries.filter((e) => {
      const sDate = e.start_date || e.date || "";
      if (state.selectedDate) {
        if (sDate !== state.selectedDate) return false;
      } else if (state.range === "today") {
        if (sDate !== today) return false;
      } else if (state.range === "week") {
        if (sDate < weekStart || sDate > today) return false;
      } else if (state.range === "month") {
        if (!sDate.startsWith(activeMonth)) return false;
      }

      if (q) {
        const hay = [
          e.mgmt_no,
          e.ext_case_no,
          e.redmine,
          e.assignee,
          e.handler,
          e.start_date,
          e.end_date,
          e.work_item,
          e.content,
          e.hours,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      const da = a.start_date || a.date || "";
      const db = b.start_date || b.date || "";
      if (da !== db) {
        return state.sortDesc ? db.localeCompare(da) : da.localeCompare(db);
      }
      return state.sortDesc ? b.row_index - a.row_index : a.row_index - b.row_index;
    });
    return list;
  }

  function getAssigneeOptions() {
    return Array.isArray(state.settings.assignees) ? state.settings.assignees : [];
  }

  function getWorkItemOptions() {
    return Array.isArray(state.settings.work_items) ? state.settings.work_items : [];
  }

  function buildWorkItemSelectOptions(selectedVal) {
    const items = getWorkItemOptions();
    const cur = String(selectedVal || "").trim();
    const opts = [`<option value="">（未選択）</option>`];
    let matched = cur === "";
    for (const item of items) {
      const sel = item === cur ? " selected" : "";
      if (item === cur) matched = true;
      opts.push(`<option value="${escapeHtml(item)}"${sel}>${escapeHtml(item)}</option>`);
    }
    if (cur && !matched) {
      opts.push(`<option value="${escapeHtml(cur)}" selected>${escapeHtml(cur)}</option>`);
    }
    return opts.join("");
  }

  // ---------- Floating Assignee Combobox Popover ----------
  let activeComboInput = null;

  function closeAssigneeComboMenu() {
    activeComboInput = null;
    $("assigneeComboMenu").classList.add("hidden");
  }

  function openAssigneeComboMenu(inputEl, { showAll = true } = {}) {
    activeComboInput = inputEl;
    const menu = $("assigneeComboMenu");
    const options = getAssigneeOptions();
    const curVal = inputEl.value.trim();
    const q = showAll ? "" : curVal.toLowerCase();
    const filtered = q ? options.filter((o) => o.toLowerCase().includes(q)) : options;

    if (options.length === 0) {
      menu.innerHTML = `<div class="combo-empty">暂未预设 担当者，可在右上角「设置」中添加，或直接手动输入</div>`;
    } else if (filtered.length === 0) {
      menu.innerHTML = `<div class="combo-empty">无匹配预设项，可直接手动输入使用</div>`;
    } else {
      menu.innerHTML = filtered
        .map((name) => {
          const isSel = name === curVal;
          return `
            <button type="button" class="combo-option ${isSel ? "selected" : ""}" data-combo-val="${escapeHtml(name)}">
              <span>${escapeHtml(name)}</span>
              ${isSel ? "<span>✓</span>" : ""}
            </button>`;
        })
        .join("");
    }

    const rect = inputEl.getBoundingClientRect();
    const width = Math.max(rect.width, 152);
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const estHeight = Math.min(230, Math.max(46, filtered.length * 36 + 14));
    const top = spaceBelow >= estHeight ? rect.bottom + 4 : Math.max(8, rect.top - estHeight - 4);
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, rect.left));

    menu.style.width = `${width}px`;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    menu.classList.remove("hidden");
  }

  // ---------- Rendering ----------
  function renderAll() {
    renderKPIs();
    renderTrendChart();
    renderCalendar();
    renderTable();
    renderDatalists();
    renderSettingsUI();
  }

  function renderKPIs() {
    const today = todayISO();
    const mondayStr = getMondayISO();
    const mondayDate = parseISODate(mondayStr);
    const monthPrefix = today.slice(0, 7);
    const goal = Number(state.settings.daily_goal || 8);
    const byDate = groupHoursByDate(state.entries);

    // Today
    const todayHours = byDate.get(today) || 0;
    const pct = goal > 0 ? Math.round((todayHours / goal) * 100) : 0;
    $("kpiTodayHours").textContent = formatHours(todayHours);
    const badge = $("todayPctBadge");
    badge.textContent = `${pct}%`;
    badge.classList.toggle("done", pct >= 100);
    $("todayProgressFill").style.width = `${Math.min(100, pct)}%`;
    const ring = $("todayRingArc");
    if (ring) {
      const circumference = 2 * Math.PI * 19;
      ring.style.strokeDashoffset = String(circumference * (1 - Math.min(1, pct / 100)));
    }
    $("kpiTodayGoalText").textContent =
      todayHours >= goal
        ? `已达每日目标 ${formatHours(goal)} 小时`
        : `距目标 ${formatHours(goal)} 小时还差 ${formatHours(goal - todayHours)} 小时`;

    // This Week
    let weekHours = 0;
    let weekDays = 0;
    const sparkData = [];
    const dayLabels = ["一", "二", "三", "四", "五", "六", "日"];
    for (let i = 0; i < 7; i++) {
      const d = new Date(mondayDate);
      d.setDate(mondayDate.getDate() + i);
      const iso = toISODate(d);
      const hrs = byDate.get(iso) || 0;
      weekHours += hrs;
      if (hrs > 0) weekDays += 1;
      sparkData.push({ iso, hrs, label: dayLabels[i], isToday: iso === today });
    }
    $("kpiWeekHours").textContent = formatHours(weekHours);
    $("kpiWeekDays").textContent = `${weekDays} 天`;

    const maxSpark = Math.max(goal, ...sparkData.map((s) => s.hrs), 1);
    $("weekSparkbars").innerHTML = sparkData
      .map((s) => {
        const hPct = s.hrs > 0 ? Math.max(18, Math.round((s.hrs / maxSpark) * 100)) : 12;
        const cls = s.isToday ? "is-today" : s.hrs > 0 ? "has-val" : "";
        return `
          <div class="spark-col" title="${s.iso} · ${formatHours(s.hrs)} 小时">
            <div class="spark-track"><div class="spark-bar ${cls}" style="height: ${hPct}%"></div></div>
            <span class="spark-day">${s.label}</span>
          </div>`;
      })
      .join("");

    // This Month
    let monthHours = 0;
    const monthDaysSet = new Set();
    for (const [dateStr, hrs] of byDate.entries()) {
      if (dateStr.startsWith(monthPrefix) && hrs > 0) {
        monthHours += hrs;
        monthDaysSet.add(dateStr);
      }
    }
    const avg = monthDaysSet.size > 0 ? monthHours / monthDaysSet.size : 0;
    $("kpiMonthLabel").textContent = `${Number(today.slice(5, 7))}月`;
    $("kpiMonthHours").textContent = formatHours(monthHours);
    $("kpiMonthAvg").textContent = `日均 ${formatHours(avg)} 小时 · 记录 ${monthDaysSet.size} 天`;

    // Cumulative
    const totalHours = state.entries.reduce((acc, e) => acc + Number(e.hours || 0), 0);
    $("kpiTotalHours").textContent = formatHours(totalHours);
    $("kpiTotalCount").textContent = `共 ${state.entries.length} 条 · ${state.months.length} 个月度文件`;
  }

  function renderTrendChart() {
    const wrap = $("trendChartWrap");
    const goal = Number(state.settings.daily_goal || 8);
    $("chartGoalLegend").textContent = `每日目标 ${formatHours(goal)}h`;

    const byDate = groupHoursByDate(state.entries);
    const today = todayISO();
    const days = [];
    for (let i = 13; i >= 0; i--) {
      const iso = offsetDateISO(-i);
      const d = parseISODate(iso);
      days.push({
        iso,
        short: `${d.getMonth() + 1}/${d.getDate()}`,
        weekday: WEEKDAYS[d.getDay()],
        hours: byDate.get(iso) || 0,
        isToday: iso === today,
        isSelected: iso === state.selectedDate,
      });
    }

    const maxVal = Math.max(goal * 1.15, ...days.map((d) => d.hours), 4);
    const W = 680;
    const H = 204;
    const padL = 32;
    const padR = 12;
    const padT = 22;
    const padB = 28;
    const chartW = W - padL - padR;
    const chartH = H - padT - padB;
    const slotW = chartW / days.length;
    const barW = Math.min(26, slotW * 0.56);

    const yFor = (val) => padT + chartH - (val / maxVal) * chartH;
    const goalY = yFor(goal);

    const gridLines = [0, 0.5, 1]
      .map((ratio) => {
        const val = Math.round(maxVal * ratio * 10) / 10;
        const y = yFor(val);
        return `
          <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-width="1" />
          <text x="${padL - 8}" y="${y + 4}" text-anchor="end" fill="var(--text-muted)" font-size="12">${Math.round(val)}</text>
        `;
      })
      .join("");

    const bars = days
      .map((d, idx) => {
        const cx = padL + idx * slotW + slotW / 2;
        const x = cx - barW / 2;
        const h = d.hours > 0 ? Math.max(4, (d.hours / maxVal) * chartH) : 3;
        const y = padT + chartH - h;
        const fill = d.isSelected
          ? "url(#barGradSelected)"
          : d.hours >= goal
          ? "url(#barGradDone)"
          : d.hours > 0
          ? "url(#barGradMain)"
          : "var(--border-strong)";
        const showLabel = idx % 2 === 1 || d.isToday;
        const todayBand = d.isToday
          ? `<rect x="${cx - slotW * 0.42}" y="${padT}" width="${slotW * 0.84}" height="${chartH}" rx="8" fill="var(--accent-soft)" opacity="0.55" />`
          : "";

        return `
          <g class="chart-bar-group" data-date="${d.iso}" data-weekday="${d.weekday}" data-hours="${formatHours(d.hours)}">
            ${todayBand}
            <rect
              class="chart-bar-rect"
              x="${x}" y="${y}" width="${barW}" height="${h}" rx="7"
              fill="${fill}" opacity="${d.hours > 0 ? 1 : 0.45}"
            />
            ${
              d.hours > 0
                ? `<text x="${cx}" y="${y - 6}" text-anchor="middle" fill="var(--text-secondary)" font-size="11.5" font-weight="600" style="paint-order: stroke; stroke: var(--surface); stroke-width: 4px; stroke-linejoin: round;">${formatHours(d.hours)}</text>`
                : ""
            }
            ${
              showLabel
                ? `<text x="${cx}" y="${H - 6}" text-anchor="middle" fill="${d.isToday ? "var(--accent-text)" : "var(--text-muted)"}" font-size="12" font-weight="${d.isToday ? "700" : "500"}">${d.isToday ? "今天" : d.short}</text>`
                : ""
            }
          </g>
        `;
      })
      .join("");

    wrap.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
        <defs>
          <linearGradient id="barGradMain" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#14b8a6" />
            <stop offset="100%" stop-color="#2563eb" />
          </linearGradient>
          <linearGradient id="barGradDone" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#10b981" />
            <stop offset="100%" stop-color="#0d9488" />
          </linearGradient>
          <linearGradient id="barGradSelected" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#f59e0b" />
            <stop offset="100%" stop-color="#d97706" />
          </linearGradient>
        </defs>
        ${gridLines}
        <line x1="${padL}" y1="${goalY}" x2="${W - padR}" y2="${goalY}" stroke="var(--amber)" stroke-width="1.4" stroke-dasharray="4 4" opacity="0.85" />
        ${bars}
      </svg>
    `;

    const tooltip = $("chartTooltip");
    wrap.querySelectorAll(".chart-bar-group").forEach((g) => {
      g.addEventListener("mouseenter", (ev) => {
        const dt = g.getAttribute("data-date");
        const wd = g.getAttribute("data-weekday");
        const hr = g.getAttribute("data-hours");
        tooltip.innerHTML = `<strong>${dt}</strong> ${wd}<br/>工数：<strong>${hr} 小时</strong>`;
        tooltip.classList.remove("hidden");
        moveTooltip(ev);
      });
      g.addEventListener("mousemove", moveTooltip);
      g.addEventListener("mouseleave", () => tooltip.classList.add("hidden"));
      g.addEventListener("click", () => toggleDateFilter(g.getAttribute("data-date")));
    });
  }

  function moveTooltip(ev) {
    const tooltip = $("chartTooltip");
    tooltip.style.left = `${Math.min(window.innerWidth - 170, ev.clientX + 12)}px`;
    tooltip.style.top = `${Math.max(12, ev.clientY - 48)}px`;
  }

  function renderCalendar() {
    const y = state.calYear;
    const m = state.calMonth;
    $("calMonthTitle").textContent = `${y}年${m + 1}月`;

    const firstDay = new Date(y, m, 1);
    const startOffset = (firstDay.getDay() + 6) % 7;
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const byDate = groupHoursByDate(state.entries);
    const today = todayISO();
    const goal = Number(state.settings.daily_goal || 8);

    const cells = [];
    for (let i = 0; i < startOffset; i++) {
      cells.push('<div class="cal-cell empty"></div>');
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${y}-${pad2(m + 1)}-${pad2(d)}`;
      const hrs = byDate.get(iso) || 0;
      let level = 0;
      if (hrs > 0) {
        const ratio = hrs / Math.max(goal, 1);
        if (ratio < 0.35) level = 1;
        else if (ratio < 0.7) level = 2;
        else if (ratio < 1.0) level = 3;
        else level = 4;
      }
      const cls = [
        "cal-cell",
        level ? `level-${level}` : "",
        iso === today ? "is-today" : "",
        iso === state.selectedDate ? "is-selected" : "",
      ]
        .filter(Boolean)
        .join(" ");

      cells.push(`
        <button type="button" class="${cls}" data-date="${iso}" title="${iso} · ${formatHours(hrs)} 小时">
          <span>${d}</span>
          ${hrs > 0 ? `<span class="cal-hrs">${formatHours(hrs)}h</span>` : ""}
        </button>
      `);
    }

    const grid = $("calendarGrid");
    grid.innerHTML = cells.join("");
    grid.querySelectorAll(".cal-cell[data-date]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const dt = btn.getAttribute("data-date");
        $("inputStartDate").value = dt;
        $("inputEndDate").value = dt;
        toggleDateFilter(dt);
      });
    });
  }

  function toggleDateFilter(dateISO) {
    state.selectedDate = state.selectedDate === dateISO ? null : dateISO;
    updateDateFilterBadge();
    renderTrendChart();
    renderCalendar();
    renderTable();
  }

  function updateDateFilterBadge() {
    const pill = $("activeDateFilter");
    if (state.selectedDate) {
      $("activeDateFilterText").textContent = `已选日期: ${state.selectedDate}`;
      pill.classList.remove("hidden");
    } else {
      pill.classList.add("hidden");
    }
  }

  function renderTable() {
    const rows = getFilteredEntries();
    const tbody = $("tableBody");
    const empty = $("emptyState");

    if (rows.length === 0) {
      tbody.innerHTML = "";
      empty.classList.remove("hidden");
      if (state.entries.length > 0) {
        $("emptyTitle").textContent = "当前筛选范围没有匹配记录";
        $("emptyDesc").textContent = "可切换「全部 / 本月」范围、切换导出月份或清空搜索词。";
      } else {
        $("emptyTitle").textContent = "还没有工数记录";
        $("emptyDesc").textContent = "在上方快速登记工数，系统将按自然月自动保存为标准 10 列 CSV 文件。";
      }
    } else {
      empty.classList.add("hidden");
      tbody.innerHTML = rows
        .map((e) => {
          const idAttr = escapeHtml(e.id);
          const monthAttr = escapeHtml(e.month);
          const idxAttr = escapeHtml(String(e.row_index));

          return `
            <tr data-id="${idAttr}" data-month="${monthAttr}" data-row-index="${idxAttr}">
              <td class="col-mgmt">
                <input class="cell-input cell-input-center mono" type="text" data-field="mgmt_no" value="${escapeHtml(e.mgmt_no)}" aria-label="管理項番" />
              </td>
              <td class="col-extcase">
                <input class="cell-input cell-input-center mono" type="text" data-field="ext_case_no" value="${escapeHtml(e.ext_case_no || "-")}" aria-label="外部案件番号" />
              </td>
              <td class="col-redmine">
                <input class="cell-input cell-input-redmine mono" type="text" data-field="redmine" value="${escapeHtml(e.redmine)}" aria-label="REDMINE" />
              </td>
              <td class="col-assignee">
                <div class="cell-combo">
                  <input class="cell-input" type="text" data-field="assignee" value="${escapeHtml(e.assignee)}" placeholder="担当者" />
                  <button type="button" class="cell-combo-toggle" data-cell-assignee-toggle title="展开 担当者 列表" aria-label="展开 担当者 列表">
                    <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2">
                      <path d="M4 6.5 8 10.5l4-4" stroke-linecap="round" stroke-linejoin="round"/>
                    </svg>
                  </button>
                </div>
              </td>
              <td class="col-handler">
                <input class="cell-input" type="text" data-field="handler" value="${escapeHtml(e.handler)}" placeholder="対応者" />
              </td>
              <td class="col-sdate">
                <input class="cell-input mono" type="date" data-field="start_date" value="${escapeHtml(e.start_date)}" />
              </td>
              <td class="col-edate">
                <input class="cell-input mono" type="date" data-field="end_date" value="${escapeHtml(e.end_date)}" />
              </td>
              <td class="col-item">
                <select class="cell-input cell-select" data-field="work_item" aria-label="作業項目">
                  ${buildWorkItemSelectOptions(e.work_item)}
                </select>
              </td>
              <td class="col-detail">
                <input class="cell-input" type="text" data-field="content" value="${escapeHtml(e.content)}" title="${escapeHtml(e.content)}" />
              </td>
              <td class="col-hours">
                <input class="cell-input cell-input-hours mono" type="text" inputmode="decimal" data-field="hours" value="${escapeHtml(formatHours(e.hours))}" />
              </td>
              <td class="col-actions">
                <div class="row-actions">
                  <button type="button" class="row-btn" data-action="clone" data-id="${idAttr}" title="复用此条内容到快速登记">
                    <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8">
                      <rect x="7" y="7" width="9" height="9" rx="2"/>
                      <path d="M13 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/>
                    </svg>
                  </button>
                  <button type="button" class="row-btn" data-action="edit" data-id="${idAttr}" title="弹窗编辑全部字段">
                    <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8">
                      <path d="M13.8 3.6a2 2 0 0 1 2.8 2.8L7.4 15.6l-3.8 1 1-3.8 9.2-9.2Z" stroke-linejoin="round"/>
                    </svg>
                  </button>
                  <button type="button" class="row-btn danger" data-action="delete" data-id="${idAttr}" title="删除记录">
                    <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8">
                      <path d="M4.5 6h11M8 6V4.5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1V6m-6 0 .7 9.5a1.5 1.5 0 0 0 1.5 1.4h3.6a1.5 1.5 0 0 0 1.5-1.4L14 6" stroke-linecap="round" stroke-linejoin="round"/>
                    </svg>
                  </button>
                </div>
              </td>
            </tr>
          `;
        })
        .join("");
    }

    const total = rows.reduce((sum, e) => sum + Number(e.hours || 0), 0);
    $("tableSummary").textContent = `当前显示 ${rows.length} 条记录 · 合计 ${formatHours(total)} 小时`;
    const activeMonth = state.exportMonth || currentMonthISO();
    const footText = `${state.dataDir}\\worklogs_${activeMonth}.csv`;
    $("csvPathFoot").textContent = footText;
    $("csvPathFoot").title = footText;
  }

  function renderDatalists() {
    // Sync strict <select> options for 作業項目 in Composer & Edit Modal
    const composerSel = $("inputWorkItem");
    const prevComposerVal = composerSel.value;
    composerSel.innerHTML = buildWorkItemSelectOptions(prevComposerVal);
    if (!getWorkItemOptions().includes(prevComposerVal)) {
      composerSel.value = "";
    }

    const editSel = $("editWorkItem");
    if (editSel) {
      const prevEditVal = editSel.value;
      editSel.innerHTML = buildWorkItemSelectOptions(prevEditVal);
    }

    const seenTasks = new Set();
    const recentTasks = [];
    for (let i = state.entries.length - 1; i >= 0; i--) {
      const c = state.entries[i].content;
      if (c && !seenTasks.has(c) && recentTasks.length < 25) {
        seenTasks.add(c);
        recentTasks.push(c);
      }
    }
    $("recentTasksList").innerHTML = recentTasks
      .map((c) => `<option value="${escapeHtml(c)}"></option>`)
      .join("");
  }

  function renderSettingsUI() {
    const enabled = Boolean(state.startup.enabled);
    $("startupToggleTop").checked = enabled;
    $("startupToggleDrawer").checked = enabled;
    $("startupPathText").textContent = state.startup.shortcut_path || "-";
    $("startupPathText").title = state.startup.shortcut_path || "";
    $("dataCsvPathText").textContent = state.dataDir || "-";
    $("dataCsvPathText").title = state.dataDir || "";
    $("dailyGoalInput").value = state.settings.daily_goal || 8;

    const handler = state.settings.handler || "";
    $("handlerQuickLabel").textContent = handler || "未设置（点此设定）";
    if (document.activeElement !== $("handlerInput")) {
      $("handlerInput").value = handler;
    }

    const assigneeList = getAssigneeOptions();
    const cloud = $("assigneeTagCloud");
    if (assigneeList.length === 0) {
      cloud.innerHTML = `<span class="muted-text">暂未预设 担当者，上方输入姓名即可添加</span>`;
    } else {
      cloud.innerHTML = assigneeList
        .map(
          (name) => `
          <span class="member-tag">
            <span>${escapeHtml(name)}</span>
            <button type="button" data-remove-assignee="${escapeHtml(name)}" title="移除 ${escapeHtml(name)}">&times;</button>
          </span>`
        )
        .join("");
    }

    const workItemList = getWorkItemOptions();
    const wiCloud = $("workItemTagCloud");
    if (workItemList.length === 0) {
      wiCloud.innerHTML = `<span class="muted-text">暂未预设作業項目，上方输入名称即可添加</span>`;
    } else {
      wiCloud.innerHTML = workItemList
        .map(
          (item) => `
          <span class="member-tag member-tag-blue">
            <span>${escapeHtml(item)}</span>
            <button type="button" data-remove-work-item="${escapeHtml(item)}" title="移除 ${escapeHtml(item)}">&times;</button>
          </span>`
        )
        .join("");
    }

    const startupMode = state.settings.startup_mode === "widget" ? "widget" : "main";
    $("startupModeGroup")
      .querySelectorAll("[data-mode]")
      .forEach((btn) => btn.classList.toggle("active", btn.getAttribute("data-mode") === startupMode));

    $("backupCountText").textContent = `${state.backups.length} 个月`;
    if (state.backups.length === 0) {
      $("backupList").innerHTML = `<li class="backup-item"><span class="backup-meta">暂无月度备份文件</span></li>`;
    } else {
      $("backupList").innerHTML = state.backups
        .map(
          (b) => `
          <li class="backup-item">
            <span class="backup-name mono">${escapeHtml(b.name)}</span>
            <span class="backup-meta mono">${escapeHtml(b.modified)} · ${formatSize(b.size)}</span>
          </li>`
        )
        .join("");
    }
  }

  // ---------- Actions ----------
  async function handleToggleStartup(enabled) {
    try {
      const res = await api("/api/startup", {
        method: "POST",
        body: JSON.stringify({ enabled }),
      });
      state.startup = res.startup;
      renderSettingsUI();
      showToast(enabled ? "已开启开机自启" : "已关闭开机自启", "success");
    } catch (err) {
      renderSettingsUI();
      showToast(err.message || "设置开机自启失败", "error");
    }
  }

  async function saveHandler() {
    const val = $("handlerInput").value.trim();
    try {
      const res = await api("/api/settings", {
        method: "POST",
        body: JSON.stringify({ handler: val }),
      });
      state.settings = res.settings;
      renderSettingsUI();
      showToast(val ? `対応者已设为：${val}` : "已清空対応者", "success");
    } catch (err) {
      showToast(err.message || "保存失败", "error");
    }
  }

  async function addAssignee() {
    const raw = $("newAssigneeInput").value.trim();
    if (!raw) return;
    const current = [...getAssigneeOptions()];
    if (current.includes(raw)) {
      showToast(`${raw} 已在列表中`);
      $("newAssigneeInput").value = "";
      return;
    }
    current.push(raw);
    try {
      const res = await api("/api/settings", {
        method: "POST",
        body: JSON.stringify({ assignees: current }),
      });
      state.settings = res.settings;
      $("newAssigneeInput").value = "";
      renderDatalists();
      renderSettingsUI();
      showToast(`已添加 担当者：${raw}`, "success");
    } catch (err) {
      showToast(err.message || "添加失败", "error");
    }
  }

  async function removeAssignee(name) {
    const current = getAssigneeOptions().filter((n) => n !== name);
    try {
      const res = await api("/api/settings", {
        method: "POST",
        body: JSON.stringify({ assignees: current }),
      });
      state.settings = res.settings;
      renderDatalists();
      renderSettingsUI();
      showToast(`已移除 担当者：${name}`);
    } catch (err) {
      showToast(err.message || "移除失败", "error");
    }
  }

  async function addWorkItem() {
    const raw = $("newWorkItemInput").value.trim();
    if (!raw) return;
    const current = [...getWorkItemOptions()];
    if (current.includes(raw)) {
      showToast(`${raw} 已在列表中`);
      $("newWorkItemInput").value = "";
      return;
    }
    current.push(raw);
    try {
      const res = await api("/api/settings", {
        method: "POST",
        body: JSON.stringify({ work_items: current }),
      });
      state.settings = res.settings;
      $("newWorkItemInput").value = "";
      renderDatalists();
      renderTable();
      renderSettingsUI();
      showToast(`已添加作業項目：${raw}`, "success");
    } catch (err) {
      showToast(err.message || "添加失败", "error");
    }
  }

  async function removeWorkItem(label) {
    const current = getWorkItemOptions().filter((n) => n !== label);
    try {
      const res = await api("/api/settings", {
        method: "POST",
        body: JSON.stringify({ work_items: current }),
      });
      state.settings = res.settings;
      renderDatalists();
      renderTable();
      renderSettingsUI();
      showToast(`已移除作業項目：${label}`);
    } catch (err) {
      showToast(err.message || "移除失败", "error");
    }
  }

  async function commitInlineCellEdit(inputEl) {
    const tr = inputEl.closest("tr");
    if (!tr) return;
    const entryId = tr.getAttribute("data-id");
    const month = tr.getAttribute("data-month");
    const rowIndex = Number(tr.getAttribute("data-row-index"));
    const field = inputEl.getAttribute("data-field");
    const entry = state.entries.find((e) => e.id === entryId);
    if (!entry) return;

    let newVal = inputEl.value;
    if (field === "hours") {
      const parsed = parseHoursInput(newVal);
      if (parsed === null) {
        showToast("工数必须在 0.01 ~ 24 小时之间", "error");
        inputEl.value = formatHours(entry.hours);
        return;
      }
      if (parsed === Number(entry.hours)) {
        inputEl.value = formatHours(parsed);
        return;
      }
      newVal = parsed;
    } else if (field === "content") {
      newVal = newVal.trim();
      if (!newVal) {
        showToast("作業内容詳細不能为空", "error");
        inputEl.value = entry.content;
        return;
      }
      if (newVal === entry.content) return;
    } else {
      newVal = newVal.trim();
      const oldVal = String(entry[field] ?? "");
      if (newVal === oldVal) return;
    }

    const patch = { [field]: newVal };
    try {
      const res = await api(`/api/entries/${encodeURIComponent(month)}/${rowIndex}`, {
        method: "PUT",
        body: JSON.stringify(patch),
      });
      state.entries = res.entries;
      state.months = res.months || state.months;
      state.backups = res.backups || state.backups;
      renderAll();
      showToast("已保存修改", "success");
    } catch (err) {
      showToast(err.message || "保存失败", "error");
      renderTable();
    }
  }

  function openEditModal(entryId) {
    const entry = state.entries.find((e) => e.id === entryId);
    if (!entry) return;
    $("editMonth").value = entry.month;
    $("editRowIndex").value = String(entry.row_index);
    $("editMgmtNo").value = entry.mgmt_no || "";
    $("editExtCaseNo").value = entry.ext_case_no || "-";
    $("editRedmine").value = entry.redmine || "";
    $("editAssignee").value = entry.assignee || "";
    $("editHandler").value = entry.handler || "";
    $("editWorkItem").innerHTML = buildWorkItemSelectOptions(entry.work_item || "");
    $("editWorkItem").value = entry.work_item || "";
    $("editStartDate").value = entry.start_date || entry.date;
    $("editEndDate").value = entry.end_date || entry.start_date || entry.date;
    $("editHours").value = formatHours(entry.hours);
    $("editContent").value = entry.content || "";
    $("editModalBackdrop").classList.remove("hidden");
    $("editContent").focus();
  }

  function closeEditModal() {
    $("editModalBackdrop").classList.add("hidden");
  }

  // ---------- Event Binding ----------
  function bindEvents() {
    const today = todayISO();
    $("inputStartDate").value = today;
    $("inputEndDate").value = today;
    state.exportMonth = currentMonthISO();
    $("exportMonthInput").value = state.exportMonth;

    // Keep end date synced when start date moves forward or matched previously
    $("inputStartDate").addEventListener("change", () => {
      const s = $("inputStartDate").value;
      if (!$("inputEndDate").value || $("inputEndDate").value < s) {
        $("inputEndDate").value = s;
      }
    });

    $("setTodayBtn").addEventListener("click", () => {
      const t = todayISO();
      $("inputStartDate").value = t;
      $("inputEndDate").value = t;
    });

    $("setYesterdayBtn").addEventListener("click", () => {
      const y = offsetDateISO(-1);
      $("inputStartDate").value = y;
      $("inputEndDate").value = y;
    });

    function updateHoursPreview() {
      const raw = $("inputHours").value.trim();
      const badge = $("hoursPreviewBadge");
      if (!raw) {
        badge.classList.add("hidden");
        return;
      }
      const parsed = parseHoursInput(raw);
      if (parsed === null) {
        badge.textContent = "范围 0.01~24";
        badge.classList.add("invalid");
        badge.classList.remove("hidden");
      } else if (!/^\d+(\.\d+)?$/.test(raw)) {
        badge.textContent = `= ${formatHours(parsed)}h`;
        badge.classList.remove("invalid");
        badge.classList.remove("hidden");
      } else {
        badge.classList.add("hidden");
      }
    }

    function updateRedminePreview() {
      const rm = extractRedmine($("inputContent").value);
      const badge = $("redminePreviewBadge");
      if (rm) {
        badge.textContent = `REDMINE: ${rm}`;
        badge.classList.remove("hidden");
      } else {
        badge.classList.add("hidden");
      }
    }

    $("inputHours").addEventListener("input", updateHoursPreview);
    $("inputContent").addEventListener("input", updateRedminePreview);

    $("hoursDecBtn").addEventListener("click", () => {
      const cur = parseHoursInput($("inputHours").value) || 1;
      const next = Math.max(0.25, Math.round((cur - 0.5) * 100) / 100);
      $("inputHours").value = formatHours(next);
      updateHoursPreview();
    });

    $("hoursIncBtn").addEventListener("click", () => {
      const cur = parseHoursInput($("inputHours").value) || 0;
      const next = Math.min(24, Math.round((cur + 0.5) * 100) / 100);
      $("inputHours").value = formatHours(next);
      updateHoursPreview();
    });

    $("quickHoursChips").addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-hours]");
      if (!btn) return;
      $("inputHours").value = btn.getAttribute("data-hours");
      updateHoursPreview();
      $("quickHoursChips").querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
      btn.classList.add("active");
      $("inputContent").focus();
    });

    $("entryForm").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const startDate = $("inputStartDate").value;
      const endDate = $("inputEndDate").value || startDate;
      const assignee = $("inputAssignee").value.trim();
      const workItem = $("inputWorkItem").value.trim();
      const hours = parseHoursInput($("inputHours").value);
      const content = $("inputContent").value.trim();
      if (!startDate || !content) return;
      if (hours === null) {
        showToast("请输入有效的工数时长（0.01 ~ 24 小时，如 2 或 1.5）", "error");
        $("inputHours").focus();
        return;
      }

      const btn = $("submitBtn");
      btn.disabled = true;
      try {
        const res = await api("/api/entries", {
          method: "POST",
          body: JSON.stringify({
            start_date: startDate,
            end_date: endDate,
            assignee,
            work_item: workItem,
            hours,
            content,
          }),
        });
        state.entries = res.entries;
        state.months = res.months || state.months;
        state.backups = res.backups || state.backups;
        $("inputHours").value = formatHours(hours);
        updateHoursPreview();
        $("inputContent").value = "";
        updateRedminePreview();
        $("quickHoursChips").querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
        renderAll();
        showToast(`已记录 ${formatHours(hours)} 小时至 ${startDate.slice(0, 7)} 月度 CSV`, "success");
        $("inputContent").focus();
      } catch (err) {
        showToast(err.message || "保存失败", "error");
      } finally {
        btn.disabled = false;
      }
    });

    // Inline table cell editing (change or Enter)
    $("tableBody").addEventListener("change", (ev) => {
      const inp = ev.target.closest(".cell-input");
      if (inp) commitInlineCellEdit(inp);
    });

    $("tableBody").addEventListener("keydown", (ev) => {
      const inp = ev.target.closest(".cell-input");
      if (!inp) return;
      if (ev.key === "Enter") {
        ev.preventDefault();
        inp.blur();
      } else if (ev.key === "Escape") {
        renderTable();
      }
    });

    // Table row action buttons & inline Assignee combobox dropdown trigger
    $("tableBody").addEventListener("click", async (ev) => {
      const assigneeToggle = ev.target.closest("[data-cell-assignee-toggle]");
      if (assigneeToggle) {
        ev.stopPropagation();
        const inp = assigneeToggle.closest(".cell-combo")?.querySelector("input");
        if (inp) {
          if (activeComboInput === inp && !$("assigneeComboMenu").classList.contains("hidden")) {
            closeAssigneeComboMenu();
          } else {
            inp.focus();
            openAssigneeComboMenu(inp, { showAll: true });
          }
        }
        return;
      }

      const btn = ev.target.closest("[data-action]");
      if (!btn) return;
      const action = btn.getAttribute("data-action");
      const id = btn.getAttribute("data-id");
      const entry = state.entries.find((e) => e.id === id);
      if (!entry) return;

      if (action === "edit") {
        openEditModal(id);
      } else if (action === "clone") {
        const t = todayISO();
        $("inputStartDate").value = t;
        $("inputEndDate").value = t;
        $("inputAssignee").value = entry.assignee || "";
        $("inputWorkItem").value = entry.work_item || "";
        $("inputHours").value = formatHours(entry.hours);
        $("inputContent").value = entry.content || "";
        updateRedminePreview();
        $("inputContent").focus();
        showToast("已复制到快速登记栏");
      } else if (action === "delete") {
        if (!confirm(`确定删除这条工数记录吗？\n\n${entry.start_date} · ${formatHours(entry.hours)} 小时\n${entry.content}`)) {
          return;
        }
        try {
          const res = await api(`/api/entries/${encodeURIComponent(entry.month)}/${entry.row_index}`, {
            method: "DELETE",
          });
          state.entries = res.entries;
          state.months = res.months || state.months;
          state.backups = res.backups || state.backups;
          renderAll();
          showToast("已删除记录", "success");
        } catch (err) {
          showToast(err.message || "删除失败", "error");
        }
      }
    });

    // Full Edit Modal
    $("closeEditModalBtn").addEventListener("click", closeEditModal);
    $("cancelEditBtn").addEventListener("click", closeEditModal);
    $("editModalBackdrop").addEventListener("click", (ev) => {
      if (ev.target === $("editModalBackdrop")) closeEditModal();
    });
    $("editForm").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const month = $("editMonth").value;
      const rowIndex = Number($("editRowIndex").value);
      const hours = parseHoursInput($("editHours").value);
      const content = $("editContent").value.trim();
      if (hours === null) {
        showToast("请输入有效的工数时长（0.01 ~ 24 小时，如 2 或 1.5）", "error");
        $("editHours").focus();
        return;
      }
      try {
        const res = await api(`/api/entries/${encodeURIComponent(month)}/${rowIndex}`, {
          method: "PUT",
          body: JSON.stringify({
            mgmt_no: $("editMgmtNo").value.trim(),
            ext_case_no: $("editExtCaseNo").value.trim() || "-",
            redmine: $("editRedmine").value.trim(),
            assignee: $("editAssignee").value.trim(),
            handler: $("editHandler").value.trim(),
            work_item: $("editWorkItem").value.trim(),
            start_date: $("editStartDate").value,
            end_date: $("editEndDate").value || $("editStartDate").value,
            hours,
            content,
          }),
        });
        state.entries = res.entries;
        state.months = res.months || state.months;
        state.backups = res.backups || state.backups;
        closeEditModal();
        renderAll();
        showToast("修改已保存至本地月度 CSV", "success");
      } catch (err) {
        showToast(err.message || "更新失败", "error");
      }
    });

    // Range tabs & Month Export picker
    $("rangeTabs").addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-range]");
      if (!btn) return;
      state.range = btn.getAttribute("data-range");
      state.selectedDate = null;
      updateDateFilterBadge();
      $("rangeTabs").querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      renderTrendChart();
      renderCalendar();
      renderTable();
    });

    $("exportMonthInput").addEventListener("change", (ev) => {
      const val = ev.target.value;
      if (val) {
        state.exportMonth = val;
        if (state.range === "month") renderTable();
        else {
          const footText = `${state.dataDir}\\worklogs_${val}.csv`;
          $("csvPathFoot").textContent = footText;
        }
      }
    });

    $("exportCsvBtn").addEventListener("click", () => {
      const month = $("exportMonthInput").value || currentMonthISO();
      const link = document.createElement("a");
      link.href = `/api/export/csv?month=${encodeURIComponent(month)}`;
      link.download = `worklogs_${month}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      showToast(`正在导出 ${month} 标准 10 列 CSV`, "success");
    });

    $("clearDateFilterBtn").addEventListener("click", () => {
      state.selectedDate = null;
      updateDateFilterBadge();
      renderTrendChart();
      renderCalendar();
      renderTable();
    });

    $("searchInput").addEventListener("input", (ev) => {
      state.search = ev.target.value;
      renderTable();
    });

    $("sortToggleBtn").addEventListener("click", () => {
      state.sortDesc = !state.sortDesc;
      $("sortLabel").textContent = state.sortDesc ? "最新优先" : "最早优先";
      renderTable();
    });

    // Calendar navigation
    $("calPrevBtn").addEventListener("click", () => {
      state.calMonth -= 1;
      if (state.calMonth < 0) {
        state.calMonth = 11;
        state.calYear -= 1;
      }
      renderCalendar();
    });
    $("calNextBtn").addEventListener("click", () => {
      state.calMonth += 1;
      if (state.calMonth > 11) {
        state.calMonth = 0;
        state.calYear += 1;
      }
      renderCalendar();
    });
    $("calTodayBtn").addEventListener("click", () => {
      const now = new Date();
      state.calYear = now.getFullYear();
      state.calMonth = now.getMonth();
      renderCalendar();
    });

    // Floating Desktop Widget launcher
    $("openWidgetBtn").addEventListener("click", async () => {
      try {
        await api("/api/widget/open", { method: "POST" });
        showToast("已打开桌面悬浮小插件", "success");
      } catch (err) {
        showToast(err.message || "打开小插件失败", "error");
      }
    });

    // People & Work Item settings (担当者, 作業項目 & 対応者)
    $("saveHandlerBtn").addEventListener("click", saveHandler);
    $("handlerInput").addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        saveHandler();
      }
    });
    $("addAssigneeBtn").addEventListener("click", addAssignee);
    $("newAssigneeInput").addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        addAssignee();
      }
    });
    $("assigneeTagCloud").addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-remove-assignee]");
      if (btn) removeAssignee(btn.getAttribute("data-remove-assignee"));
    });

    $("addWorkItemBtn").addEventListener("click", addWorkItem);
    $("newWorkItemInput").addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        addWorkItem();
      }
    });
    $("workItemTagCloud").addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-remove-work-item]");
      if (btn) removeWorkItem(btn.getAttribute("data-remove-work-item"));
    });

    // Assignee Combobox dropdown toggles (Composer & Edit Modal)
    document.querySelectorAll("[data-combo-target]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const targetId = btn.getAttribute("data-combo-target");
        const inp = $(targetId);
        if (!inp) return;
        if (activeComboInput === inp && !$("assigneeComboMenu").classList.contains("hidden")) {
          closeAssigneeComboMenu();
        } else {
          inp.focus();
          openAssigneeComboMenu(inp, { showAll: true });
        }
      });
    });

    ["inputAssignee", "editAssignee"].forEach((id) => {
      const inp = $(id);
      if (!inp) return;
      inp.addEventListener("input", () => openAssigneeComboMenu(inp, { showAll: false }));
    });

    $("tableBody").addEventListener("input", (ev) => {
      const inp = ev.target.closest('input[data-field="assignee"]');
      if (inp) openAssigneeComboMenu(inp, { showAll: false });
    });

    $("assigneeComboMenu").addEventListener("mousedown", (ev) => {
      ev.preventDefault();
    });

    $("assigneeComboMenu").addEventListener("click", (ev) => {
      const opt = ev.target.closest("[data-combo-val]");
      if (!opt || !activeComboInput) return;
      const val = opt.getAttribute("data-combo-val");
      const target = activeComboInput;
      target.value = val;
      closeAssigneeComboMenu();
      if (target.classList.contains("cell-input")) {
        commitInlineCellEdit(target);
      } else {
        target.focus();
      }
    });

    document.addEventListener("click", (ev) => {
      if (
        !ev.target.closest("#assigneeComboMenu") &&
        !ev.target.closest(".combobox") &&
        !ev.target.closest(".cell-combo")
      ) {
        closeAssigneeComboMenu();
      }
    });

    window.addEventListener("resize", closeAssigneeComboMenu);
    window.addEventListener("scroll", closeAssigneeComboMenu, true);

    // Startup mode & toggles
    $("startupModeGroup").addEventListener("click", async (ev) => {
      const btn = ev.target.closest("[data-mode]");
      if (!btn) return;
      const mode = btn.getAttribute("data-mode");
      try {
        const res = await api("/api/settings", {
          method: "POST",
          body: JSON.stringify({ startup_mode: mode }),
        });
        state.settings = res.settings;
        renderSettingsUI();
        showToast(
          mode === "widget" ? "开机自启将默认打开桌面小插件" : "开机自启将默认打开完整主界面",
          "success"
        );
      } catch (err) {
        showToast(err.message || "更新自启模式失败", "error");
      }
    });

    $("startupToggleTop").addEventListener("change", (ev) => handleToggleStartup(ev.target.checked));
    $("startupToggleDrawer").addEventListener("change", (ev) => handleToggleStartup(ev.target.checked));

    // Theme toggle
    $("themeToggleBtn").addEventListener("click", async () => {
      const next = state.settings.theme === "dark" ? "light" : "dark";
      applyTheme(next);
      state.settings.theme = next;
      try {
        await api("/api/settings", { method: "POST", body: JSON.stringify({ theme: next }) });
      } catch (_) {}
    });

    // Daily goal
    $("dailyGoalInput").addEventListener("change", async (ev) => {
      const val = Number(ev.target.value);
      if (!(val >= 0.5 && val <= 24)) return;
      try {
        const res = await api("/api/settings", {
          method: "POST",
          body: JSON.stringify({ daily_goal: val }),
        });
        state.settings = res.settings;
        renderKPIs();
        renderTrendChart();
        renderCalendar();
        showToast(`每日目标已更新为 ${formatHours(val)} 小时`, "success");
      } catch (err) {
        showToast(err.message || "保存失败", "error");
      }
    });

    // Settings drawer
    const openDrawer = () => {
      loadState(true);
      $("settingsBackdrop").classList.remove("hidden");
    };
    const closeDrawer = () => $("settingsBackdrop").classList.add("hidden");

    $("openSettingsBtn").addEventListener("click", openDrawer);
    $("handlerBannerBtn").addEventListener("click", openDrawer);
    $("closeSettingsBtn").addEventListener("click", closeDrawer);
    $("settingsBackdrop").addEventListener("click", (ev) => {
      if (ev.target === $("settingsBackdrop")) closeDrawer();
    });

    // Native Explorer / Excel actions
    const openDataDir = async () => {
      try {
        const res = await api("/api/open-data-dir", { method: "POST", body: JSON.stringify({}) });
        showToast(`已打开数据目录${res.path ? `：${res.path}` : ""}`, "success");
      } catch (e) {
        showToast(e.message || "打开数据目录失败", "error");
      }
    };
    const openCsv = async () => {
      try {
        const month = $("exportMonthInput").value || currentMonthISO();
        await api("/api/open-csv", {
          method: "POST",
          body: JSON.stringify({ month }),
        });
        showToast(`正在打开 ${month} 月度 CSV`, "success");
      } catch (e) {
        showToast(e.message || "打开 CSV 失败", "error");
      }
    };

    $("openDataDirBtn").addEventListener("click", openDataDir);
    $("drawerOpenDataBtn").addEventListener("click", openDataDir);
    $("openCsvBtn").addEventListener("click", openCsv);
    $("drawerOpenCsvBtn").addEventListener("click", openCsv);
    $("openStartupDirBtn").addEventListener("click", async () => {
      try {
        await api("/api/open-startup-dir", { method: "POST", body: JSON.stringify({}) });
        showToast("已打开系统启动目录", "success");
      } catch (e) {
        showToast(e.message || "打开启动目录失败", "error");
      }
    });
    $("reloadBtn").addEventListener("click", () => loadState(false));

    $("createBackupBtn").addEventListener("click", async () => {
      try {
        const res = await api("/api/backup", { method: "POST", body: JSON.stringify({}) });
        state.backups = res.backups || [];
        renderSettingsUI();
        showToast("已更新全部月度 CSV 备份", "success");
      } catch (err) {
        showToast(err.message || "备份失败", "error");
      }
    });

    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        closeAssigneeComboMenu();
        closeEditModal();
        closeDrawer();
      }
    });
  }

  // ---------- Lifecycle SSE & Taskbar Registration ----------
  function connectLifecycleStream() {
    if (window.location.search.includes("nosse=1")) return;
    try {
      const es = new EventSource("/api/events");
      es.addEventListener("changed", () => {
        loadState(true);
      });
    } catch (_) {}
  }

  function registerMainTaskbarIcon() {
    if (window.location.search.includes("nosse=1")) return;
    api("/api/main/window", { method: "POST", body: JSON.stringify({}) }).catch(() => {});
  }

  function init() {
    bindEvents();
    connectLifecycleStream();
    loadState(true);
    registerMainTaskbarIcon();
  }

  init();
})();
