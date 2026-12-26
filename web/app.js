(() => {
  "use strict";

  const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

  const state = {
    entries: [],
    settings: { theme: "light", daily_goal: 8.0 },
    startup: { enabled: false, shortcut_path: "", startup_dir: "" },
    backups: [],
    csvPath: "",
    dataDir: "",
    range: "all",
    selectedDate: null,
    search: "",
    sortDesc: true,
    calYear: new Date().getFullYear(),
    calMonth: new Date().getMonth(), // 0-indexed
  };

  // Timer state
  const timer = {
    running: false,
    startedAt: 0,
    accumulatedMs: 0,
    rafId: null,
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
    const [y, m, d] = str.split("-").map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
  }

  function todayISO() {
    return toISODate(new Date());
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
    return Number.isInteger(n) ? String(n) : String(n);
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
    if (/^\d+(\.\d+)?$/.test(plain)) {
      val = Number(plain);
    }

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
    return String(text)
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
    }, 2600);
  }

  // ---------- API Layer ----------
  async function api(path, options = {}) {
    const res = await fetch(path, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `请求失败 (${res.status})`);
    }
    return data;
  }

  async function loadState(silent = false) {
    try {
      const data = await api("/api/state");
      state.entries = data.entries || [];
      state.settings = data.settings || state.settings;
      state.startup = data.startup || state.startup;
      state.backups = data.backups || [];
      state.csvPath = data.csv_path || "";
      state.dataDir = data.data_dir || "";
      applyTheme(state.settings.theme || "light");
      renderAll();
      if (!silent) showToast("已同步本地 CSV 数据", "success");
    } catch (err) {
      showToast(err.message || "加载数据失败", "error");
    }
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme === "dark" ? "dark" : "light");
  }

  // ---------- Aggregation Helpers ----------
  function groupHoursByDate(entries) {
    const map = new Map();
    for (const e of entries) {
      map.set(e.date, Math.round(((map.get(e.date) || 0) + Number(e.hours || 0)) * 100) / 100);
    }
    return map;
  }

  function getFilteredEntries() {
    const today = todayISO();
    const weekStart = getMondayISO();
    const monthPrefix = today.slice(0, 7);
    const q = state.search.trim().toLowerCase();

    let list = state.entries.filter((e) => {
      if (state.selectedDate) {
        if (e.date !== state.selectedDate) return false;
      } else if (state.range === "today") {
        if (e.date !== today) return false;
      } else if (state.range === "week") {
        if (e.date < weekStart || e.date > today) return false;
      } else if (state.range === "month") {
        if (!e.date.startsWith(monthPrefix)) return false;
      }

      if (q) {
        const hay = `${e.date} ${e.content} ${e.hours}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (a.date !== b.date) {
        return state.sortDesc
          ? b.date.localeCompare(a.date)
          : a.date.localeCompare(b.date);
      }
      return state.sortDesc ? b.id - a.id : a.id - b.id;
    });
    return list;
  }

  // ---------- Rendering ----------
  function renderAll() {
    renderKPIs();
    renderTrendChart();
    renderCalendar();
    renderTable();
    renderRecentDatalist();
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

    // This Week (Mon - Sun)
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
    $("kpiTotalCount").textContent = `共 ${state.entries.length} 条工数明细`;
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

    // Grid lines
    const gridSteps = [0, 0.5, 1];
    const gridLines = gridSteps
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
      g.addEventListener("click", () => {
        const dt = g.getAttribute("data-date");
        toggleDateFilter(dt);
      });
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
    const startOffset = (firstDay.getDay() + 6) % 7; // Monday = 0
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
        $("inputDate").value = dt;
        toggleDateFilter(dt);
      });
    });
  }

  function toggleDateFilter(dateISO) {
    if (state.selectedDate === dateISO) {
      state.selectedDate = null;
    } else {
      state.selectedDate = dateISO;
    }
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
        $("emptyTitle").textContent = "没有符合筛选条件的记录";
        $("emptyDesc").textContent = "可以尝试切换时间范围、清除日期筛选或清空搜索关键词。";
      } else {
        $("emptyTitle").textContent = "还没有工数记录";
        $("emptyDesc").textContent = "在上方输入日期、工数时长与作业内容，记录将自动保存为通用 CSV 文件。";
      }
    } else {
      empty.classList.add("hidden");
      const dayCounts = new Map();
      const dayTotals = new Map();
      for (const r of rows) {
        dayCounts.set(r.date, (dayCounts.get(r.date) || 0) + 1);
        dayTotals.set(r.date, Math.round(((dayTotals.get(r.date) || 0) + Number(r.hours || 0)) * 100) / 100);
      }
      const seenDates = new Set();

      tbody.innerHTML = rows
        .map((e) => {
          const d = parseISODate(e.date);
          const dayIdx = d.getDay();
          const weekday = Number.isNaN(dayIdx) ? "" : WEEKDAYS[dayIdx];
          const isWeekend = dayIdx === 0 || dayIdx === 6;
          const isFirstOfMultiDay = !seenDates.has(e.date) && (dayCounts.get(e.date) || 0) > 1;
          seenDates.add(e.date);
          const daySumBadge = isFirstOfMultiDay
            ? `<span class="day-total-tag mono" title="当日合计">共 ${formatHours(dayTotals.get(e.date))}h</span>`
            : "";

          return `
            <tr data-id="${e.id}">
              <td class="col-date">
                <div class="date-cell">
                  <span class="date-main mono">${escapeHtml(e.date)}</span>
                  ${weekday ? `<span class="weekday-tag ${isWeekend ? "weekend" : ""}">${weekday}</span>` : ""}
                  ${daySumBadge}
                </div>
              </td>
              <td class="col-hours">
                <span class="hours-pill mono">${escapeHtml(formatHours(e.hours))} 小时</span>
              </td>
              <td class="col-content">
                <div class="content-cell">${escapeHtml(e.content)}</div>
              </td>
              <td class="col-actions">
                <div class="row-actions">
                  <button type="button" class="row-btn" data-action="clone" data-id="${e.id}" title="复用此条内容到快速登记">
                    <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8">
                      <rect x="7" y="7" width="9" height="9" rx="2"/>
                      <path d="M13 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/>
                    </svg>
                  </button>
                  <button type="button" class="row-btn" data-action="edit" data-id="${e.id}" title="编辑记录">
                    <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8">
                      <path d="M13.8 3.6a2 2 0 0 1 2.8 2.8L7.4 15.6l-3.8 1 1-3.8 9.2-9.2Z" stroke-linejoin="round"/>
                    </svg>
                  </button>
                  <button type="button" class="row-btn danger" data-action="delete" data-id="${e.id}" title="删除记录">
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
    $("csvPathFoot").textContent = state.csvPath;
    $("csvPathFoot").title = state.csvPath;
  }

  function renderRecentDatalist() {
    const seen = new Set();
    const recent = [];
    for (let i = state.entries.length - 1; i >= 0 && recent.length < 20; i--) {
      const c = state.entries[i].content;
      if (c && !seen.has(c)) {
        seen.add(c);
        recent.push(c);
      }
    }
    $("recentTasksList").innerHTML = recent
      .map((c) => `<option value="${escapeHtml(c)}"></option>`)
      .join("");
  }

  function renderSettingsUI() {
    const enabled = Boolean(state.startup.enabled);
    $("startupToggleTop").checked = enabled;
    $("startupToggleDrawer").checked = enabled;
    $("startupPathText").textContent = state.startup.shortcut_path || "-";
    $("startupPathText").title = state.startup.shortcut_path || "";
    $("dataCsvPathText").textContent = state.csvPath || "-";
    $("dataCsvPathText").title = state.csvPath || "";
    $("dailyGoalInput").value = state.settings.daily_goal || 8;
    const startupMode = state.settings.startup_mode === "widget" ? "widget" : "main";
    $("startupModeGroup")
      .querySelectorAll("[data-mode]")
      .forEach((btn) => btn.classList.toggle("active", btn.getAttribute("data-mode") === startupMode));

    $("backupCountText").textContent = `${state.backups.length} 份`;
    if (state.backups.length === 0) {
      $("backupList").innerHTML = `<li class="backup-item"><span class="backup-meta">暂无快照备份</span></li>`;
    } else {
      $("backupList").innerHTML = state.backups
        .slice(0, 12)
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

  // ---------- Timer ----------
  function formatStopwatch(ms) {
    const totalSec = Math.floor(ms / 1000);
    const hh = Math.floor(totalSec / 3600);
    const mm = Math.floor((totalSec % 3600) / 60);
    const ss = totalSec % 60;
    return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
  }

  function getElapsedMs() {
    return timer.accumulatedMs + (timer.running ? Date.now() - timer.startedAt : 0);
  }

  function tickTimer() {
    $("timerDisplay").textContent = formatStopwatch(getElapsedMs());
    if (timer.running) {
      timer.rafId = requestAnimationFrame(tickTimer);
    }
  }

  function updateTimerButtons() {
    const elapsed = getElapsedMs();
    $("timerPill").classList.toggle("running", timer.running);
    $("timerToggleBtn").textContent = timer.running ? "暂停" : elapsed > 0 ? "继续" : "开始";
    $("timerApplyBtn").classList.toggle("hidden", elapsed < 60_000 && !timer.running && elapsed === 0);
    $("timerResetBtn").classList.toggle("hidden", elapsed === 0 && !timer.running);
    if (elapsed > 0) {
      $("timerApplyBtn").classList.remove("hidden");
      $("timerResetBtn").classList.remove("hidden");
    }
  }

  function initTimer() {
    $("timerToggleBtn").addEventListener("click", () => {
      if (timer.running) {
        timer.accumulatedMs += Date.now() - timer.startedAt;
        timer.running = false;
        if (timer.rafId) cancelAnimationFrame(timer.rafId);
      } else {
        timer.startedAt = Date.now();
        timer.running = true;
        tickTimer();
      }
      updateTimerButtons();
    });

    $("timerApplyBtn").addEventListener("click", () => {
      const ms = getElapsedMs();
      const rawHours = ms / 3_600_000;
      // Round up to nearest 0.25h minimum 0.25h, or 2 decimals if precise
      const snapped = Math.max(0.25, Math.round(rawHours * 4) / 4);
      $("inputHours").value = formatHours(snapped);
      $("inputContent").focus();
      showToast(`已填入计时时长：${formatHours(snapped)} 小时`, "success");
    });

    $("timerResetBtn").addEventListener("click", () => {
      timer.running = false;
      timer.accumulatedMs = 0;
      if (timer.rafId) cancelAnimationFrame(timer.rafId);
      $("timerDisplay").textContent = "00:00:00";
      updateTimerButtons();
    });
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

  function openEditModal(entryId) {
    const entry = state.entries.find((e) => e.id === entryId);
    if (!entry) return;
    $("editId").value = String(entry.id);
    $("editDate").value = entry.date;
    $("editHours").value = formatHours(entry.hours);
    $("editContent").value = entry.content;
    $("editModalBackdrop").classList.remove("hidden");
    $("editContent").focus();
  }

  function closeEditModal() {
    $("editModalBackdrop").classList.add("hidden");
  }

  // ---------- Event Binding ----------
  function bindEvents() {
    $("inputDate").value = todayISO();

    $("setTodayBtn").addEventListener("click", () => {
      $("inputDate").value = todayISO();
    });

    $("setYesterdayBtn").addEventListener("click", () => {
      $("inputDate").value = offsetDateISO(-1);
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

    $("inputHours").addEventListener("input", updateHoursPreview);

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
      const date = $("inputDate").value;
      const hours = parseHoursInput($("inputHours").value);
      const content = $("inputContent").value.trim();
      if (!date || !content) return;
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
          body: JSON.stringify({ date, hours, content }),
        });
        state.entries = res.entries;
        $("inputHours").value = formatHours(hours);
        updateHoursPreview();
        $("inputContent").value = "";
        $("quickHoursChips").querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
        renderAll();
        showToast(`已记录 ${formatHours(hours)} 小时工数`, "success");
        $("inputContent").focus();
      } catch (err) {
        showToast(err.message || "保存失败", "error");
      } finally {
        btn.disabled = false;
      }
    });

    // Table actions
    $("tableBody").addEventListener("click", async (ev) => {
      const btn = ev.target.closest("[data-action]");
      if (!btn) return;
      const action = btn.getAttribute("data-action");
      const id = Number(btn.getAttribute("data-id"));
      const entry = state.entries.find((e) => e.id === id);
      if (!entry) return;

      if (action === "edit") {
        openEditModal(id);
      } else if (action === "clone") {
        $("inputDate").value = todayISO();
        $("inputHours").value = formatHours(entry.hours);
        $("inputContent").value = entry.content;
        $("inputContent").focus();
        showToast("已复制到快速登记栏");
      } else if (action === "delete") {
        if (!confirm(`确定删除这条工数记录吗？\n\n${entry.date} · ${formatHours(entry.hours)} 小时\n${entry.content}`)) {
          return;
        }
        try {
          const res = await api(`/api/entries/${id}`, { method: "DELETE" });
          state.entries = res.entries;
          renderAll();
          showToast("已删除记录", "success");
        } catch (err) {
          showToast(err.message || "删除失败", "error");
        }
      }
    });

    // Edit Modal
    $("closeEditModalBtn").addEventListener("click", closeEditModal);
    $("cancelEditBtn").addEventListener("click", closeEditModal);
    $("editModalBackdrop").addEventListener("click", (ev) => {
      if (ev.target === $("editModalBackdrop")) closeEditModal();
    });
    $("editForm").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const id = Number($("editId").value);
      const date = $("editDate").value;
      const hours = parseHoursInput($("editHours").value);
      const content = $("editContent").value.trim();
      if (hours === null) {
        showToast("请输入有效的工数时长（0.01 ~ 24 小时，如 2 或 1.5）", "error");
        $("editHours").focus();
        return;
      }
      try {
        const res = await api(`/api/entries/${id}`, {
          method: "PUT",
          body: JSON.stringify({ date, hours, content }),
        });
        state.entries = res.entries;
        closeEditModal();
        renderAll();
        showToast("修改已保存至本地 CSV", "success");
      } catch (err) {
        showToast(err.message || "更新失败", "error");
      }
    });

    // Range Tabs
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

    // Startup mode toggle (main vs widget)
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

    // Startup toggles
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

    // Daily goal change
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
    $("closeSettingsBtn").addEventListener("click", closeDrawer);
    $("settingsBackdrop").addEventListener("click", (ev) => {
      if (ev.target === $("settingsBackdrop")) closeDrawer();
    });

    // Native Explorer / Excel actions
    const openDataDir = () => api("/api/open-data-dir", { method: "POST" }).catch((e) => showToast(e.message, "error"));
    const openCsv = () => api("/api/open-csv", { method: "POST" }).catch((e) => showToast(e.message, "error"));

    $("openDataDirBtn").addEventListener("click", openDataDir);
    $("drawerOpenDataBtn").addEventListener("click", openDataDir);
    $("openCsvBtn").addEventListener("click", openCsv);
    $("drawerOpenCsvBtn").addEventListener("click", openCsv);
    $("openStartupDirBtn").addEventListener("click", () =>
      api("/api/open-startup-dir", { method: "POST" }).catch((e) => showToast(e.message, "error"))
    );
    $("reloadBtn").addEventListener("click", () => loadState(false));

    $("createBackupBtn").addEventListener("click", async () => {
      try {
        const res = await api("/api/backup", { method: "POST" });
        state.backups = res.backups || [];
        renderSettingsUI();
        showToast("已创建本地 CSV 快照备份", "success");
      } catch (err) {
        showToast(err.message || "备份失败", "error");
      }
    });

    // Escape closes modal/drawer
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        closeEditModal();
        closeDrawer();
      }
    });
  }

  // ---------- Lifecycle SSE ----------
  function connectLifecycleStream() {
    if (window.location.search.includes("nosse=1")) return;
    try {
      const es = new EventSource("/api/events");
      es.addEventListener("changed", () => {
        loadState(true);
      });
      es.onerror = () => {
        // Automatic browser reconnect; if server stopped, nothing noisy happens.
      };
    } catch (_) {}
  }

  // ---------- Bootstrap ----------
  function init() {
    initTimer();
    bindEvents();
    connectLifecycleStream();
    loadState(true);
  }

  init();
})();
