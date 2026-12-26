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
| **纯本地离线运行** | 100% 离线，无任何外部 CDN、无遥测上报；本地服务严格绑定 `127.0.0.1` 回环地址，不触发防火墙弹窗，关闭窗口后自动清理后台进程。 |
| **软件损坏数据仍可读** | 主数据直接保存为 `data/worklogs.csv`（**UTF-8 带 BOM** 编码），列头固定为 `日期,工数时长,作业内容`。即使卸载本工具，直接用 **Excel、WPS 或记事本** 打开即可无乱码读取和编辑（亦兼容回读旧版 Excel 的 GB18030 编码）。 |
| **防损坏写入与自动备份** | 每次写入采用「临时文件 + `fsync` + 原子替换」防止异常断电损坏文件，并每日自动在 `data/backups/` 保留最近 30 份 CSV 快照。 |
| **开机自启（不改注册表）** | 通过 Windows 官方 COM `IShellLinkW` 接口在当前用户的标准启动文件夹写入/移除 `.lnk` 快捷方式，不修改系统注册表、不调用 PowerShell/VBS；支持配置开机直达「主界面」或「桌面小插件」。 |
| **桌面悬浮小插件** | 自动停靠桌面右下角并 **Always-on-Top 置顶悬浮**，支持一键切换「展开 / 极简」尺寸、迷你计时器、回车秒记，且通过本地 SSE 与主界面实时双向同步。 |

---

## 快速开始（10 秒上手）

### 环境要求
- Windows 10 / 11（系统自带 Microsoft Edge）
- Python 3.10+（无需 `pip install` 任何第三方库）

### 方式一：直接下载 Release 压缩包（推荐）
1. 前往右侧 **[Releases](https://github.com/Ariayy/TimeCheck/releases/latest)** 下载最新 `TimeCheck-v1.0.1.zip` 并解压到任意目录。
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

所有工数记录实时保存在程序目录下的 `data/worklogs.csv`（该目录已在 `.gitignore` 中排除，不会泄露隐私）：

```csv
日期,工数时长,作业内容
2026-12-26,2.5,完成工数统计看板接口联调与边界测试
2026-12-26,3,重构本地 CSV 原子写入模块并补充 GB18030 兼容
```

- 在界面中点击 **「打开 CSV」** 可直接调用 Excel / WPS 打开编辑，编辑保存后点右上角刷新按钮即可立刻同步回界面。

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
└── docs/screenshots/       # README 展示截图
```

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源，欢迎自由使用、二次开发或提交 Issue / PR！
