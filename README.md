<div align="center">
  <img src="assets/app.png" alt="TimeCheck Logo" width="84" height="84" />
  <h1>工数手账 · TimeCheck</h1>
  <p><strong>纯净、轻量、高颜值的纯本地 Windows 工数记录工具 &amp; 桌面悬浮小插件</strong></p>
  <p><em>A clean, offline-first local worklog &amp; timesheet tracker with an always-on-top desktop widget for Windows.</em></p>

  <p>
    <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D6?style=flat-square&logo=windows" alt="Windows" />
    <img src="https://img.shields.io/badge/Python-3.10%2B%20Stdlib%20Only-0D9488?style=flat-square&logo=python&logoColor=white" alt="Python" />
    <img src="https://img.shields.io/badge/Dependencies-Zero-2563EB?style=flat-square" alt="Zero Dependencies" />
    <img src="https://img.shields.io/badge/Storage-Local%20UTF--8%20CSV-059669?style=flat-square" alt="Local CSV" />
    <img src="https://img.shields.io/badge/License-MIT-64748B?style=flat-square" alt="MIT License" />
  </p>
</div>

---

## 界面预览

### 主界面（晨雾瓷白 · 亮色模式）
<p align="center">
  <img src="docs/screenshots/dashboard-light.png" alt="工数手账亮色主界面" width="100%" />
</p>

### 主界面（深夜墨玉 · 暗色模式）
<p align="center">
  <img src="docs/screenshots/dashboard-dark.png" alt="工数手账暗色主界面" width="100%" />
</p>

### 桌面悬浮小插件模式（置顶快速追加 · 展开 / 极简）
<p align="center">
  <img src="docs/screenshots/widget-light.png" alt="桌面悬浮小插件亮色模式" width="46%" />
  &nbsp;&nbsp;
  <img src="docs/screenshots/widget-dark.png" alt="桌面悬浮小插件暗色模式" width="46%" />
</p>
<p align="center">
  <img src="docs/screenshots/widget-compact.png" alt="桌面悬浮小插件极简折叠模式" width="46%" />
</p>

---

## 为什么做 TimeCheck？

很多个人或团队小工具在 Windows 上容易遇到三个痛点：**打包 EXE 被杀毒软件误报**、**私有数据库坏了数据读不出来**、**记录工数步骤太繁琐**。TimeCheck 从架构层彻底解决这三个问题：

| 核心特性 | 实现方式与优势 |
| :--- | :--- |
| **零杀毒软件误报** | 不使用 PyInstaller / Nuitka 等易被误报的未签名加壳 `.exe`。仅调用系统内已有的官方数字签名程序 `pythonw.exe` + `msedge.exe --app`，全源码明文可见、零第三方依赖。 |
| **任务栏独立图标** | 通过 Windows `SHGetPropertyStoreForWindow`（`AppUserModelID`）与 `WM_SETICON` 赋予主界面和悬浮小插件各自独立的任务栏图标，不与普通 Edge 浏览器合并。 |
| **纯本地按月 CSV 存储** | 按自然月分别保存为 `data/worklogs_YYYY-MM.csv`（**UTF-8 带 BOM** 标准 10 列），`data/backups/` 同样按月独立备份；即使卸载软件，Excel / WPS 打开即可直接阅读与提交。 |
| **标准 10 列导出 & 自动提取 REDMINE** | 默认按自然月一键导出：`管理項番`、`外部案件番号`（默认 `-`）、`REDMINE`（自动提取作业内容中 `#` + 5 位及以上数字的前 5 位，如 `#12345`）、`担当者`、`対応者`、`作業開始日`、`作業終了日`、`作業項目`、`作業内容詳細`、`作業工数（h）`；主界面表格全列支持直接点击行内编辑。 |
| **开机自启（不改注册表）** | 通过 Windows 官方 COM `IShellLinkW` 接口在当前用户的标准启动文件夹写入/移除 `.lnk` 快捷方式，不修改系统注册表、不调用 PowerShell/VBS；支持配置开机直达「主界面」或「桌面小插件」。 |
| **桌面悬浮小插件** | 自动停靠桌面右下角并 **Always-on-Top 置顶悬浮**，作业内容左侧集成 `担当者`（下拉/手输）与 `作業項目`（严格下拉），支持展开/极简切换与主界面实时双向同步。 |

---

## 快速开始（10 秒上手）

### 环境要求
- Windows 10 / 11（系统自带 Microsoft Edge）
- Python 3.10+（无需 `pip install` 任何第三方库）

### 方式一：直接下载 Release 压缩包（推荐）
1. 前往右侧 **[Releases](https://github.com/Ariayy/TimeCheck/releases/latest)** 下载最新 `TimeCheck-v2.0.0.zip` 并解压到任意目录。
2. 在解压目录打开终端，运行一次初始化脚本生成本机图标与快捷方式：
   ```powershell
   python setup_shortcuts.py
   ```
   *(如果希望同时在桌面创建快捷方式，可运行 `python setup_shortcuts.py --desktop`)*
3. 双击生成的快捷方式即可启动（无黑框闪现）：
   - **`工数手账.lnk`** — 启动完整主界面（统计看板、14 天趋势图、月度热力日历、明细管理）
   - **`工数小插件.lnk`** — 启动桌面右下角置顶悬浮小插件（随时快速追加工数）

### 方式二：Git 克隆运行
```powershell
git clone https://github.com/Ariayy/TimeCheck.git
cd TimeCheck
python setup_shortcuts.py
```

### 命令行启动（可选）
```powershell
pythonw app.pyw           # 启动完整主界面
pythonw app.pyw --widget  # 启动桌面悬浮小插件
```

---

## 数据格式说明

所有工数记录按自然月保存在程序目录下的 `data/worklogs_YYYY-MM.csv`（备份目录 `data/backups/worklogs_YYYY-MM.csv` 同样按月独立保存，均已在 `.gitignore` 中排除）：

```csv
管理項番,外部案件番号,REDMINE,担当者,対応者,作業開始日,作業終了日,作業項目,作業内容詳細,作業工数（h）
,-,#12345,竹下,王小明,2026-12-28,2026-12-28,開発,#12345 画面レイアウト修正と単体テスト,2.5
```

- 在主界面中点击 **「导出月度 CSV」** 即可按自然月导出标准 10 列报表；点击 **「打开 CSV」** 可直接调用 Excel / WPS 打开编辑。

---

## 目录结构

```text
TimeCheck/
├── app.pyw                 # 主程序入口（支持 --widget 启动悬浮小插件）
├── setup_shortcuts.py      # 一键生成图标与本机 .lnk 快捷方式
├── backend/
│   ├── storage.py          # UTF-8 BOM CSV 原子存储、GB18030 兼容与自动快照备份
│   ├── startup.py          # Windows 启动文件夹快捷方式管理（官方 COM IShellLinkW）
│   ├── win_helper.py       # Win32 user32.dll 窗口置顶、DPI 缩放与右下角停靠
│   ├── server.py           # 127.0.0.1 本地 HTTP API 与 SSE 实时双向同步服务
│   └── icon_gen.py         # 零依赖纯 Python 多分辨率 .ico / .png 图标生成器
├── web/                    # 100% 离线本地前端界面（主界面 + 悬浮小插件）
├── assets/                 # 应用图标 (.ico / .png)
├── config/                 # 本地配置文件 (settings.json，与数据分离)
├── data/                   # 纯净的按月 CSV 工数数据 (worklogs_YYYY-MM.csv) 与 backups/
└── docs/screenshots/       # README 展示截图
```

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源，欢迎自由使用、二次开发或提交 Issue / PR！
