<div align="center">

<img src="docs/images/icon.png" width="180" alt="Project icon: AI assistants brainstorming around a table">

# Brainstorm With ALL Your Friends

**邀请你所有的 AI 朋友，一起开会！** 🎉

[![Stars](https://img.shields.io/github/stars/ungrandroi/Brainstorm-With-ALL-Your-Friends?style=flat-square&logo=github&label=Stars&color=5747df)](https://github.com/ungrandroi/Brainstorm-With-ALL-Your-Friends/stargazers)
[![Forks](https://img.shields.io/github/forks/ungrandroi/Brainstorm-With-ALL-Your-Friends?style=flat-square&logo=github&label=Forks&color=5747df)](https://github.com/ungrandroi/Brainstorm-With-ALL-Your-Friends/forks)
[![Watchers](https://img.shields.io/github/watchers/ungrandroi/Brainstorm-With-ALL-Your-Friends?style=flat-square&logo=github&label=Watch&color=5747df)](https://github.com/ungrandroi/Brainstorm-With-ALL-Your-Friends/watchers)
[![Last commit](https://img.shields.io/github/last-commit/ungrandroi/Brainstorm-With-ALL-Your-Friends?style=flat-square&color=19b88d)](https://github.com/ungrandroi/Brainstorm-With-ALL-Your-Friends/commits/main)
[![License: MIT](https://img.shields.io/badge/License-MIT-19b88d?style=flat-square)](LICENSE)
![Windows](https://img.shields.io/badge/Windows-only%20for%20now-657089?style=flat-square)
![Python 3.12](https://img.shields.io/badge/Python-3.12-657089?style=flat-square&logo=python&logoColor=white)
![Node.js 22](https://img.shields.io/badge/Node.js-22-657089?style=flat-square&logo=nodedotjs&logoColor=white)

🌐 点下面的语言名展开或收起 · Click a language below to open or close it

</div>

<details>
<summary><b>English</b></summary>

<br>

<div align="center">

**Invite all your AI friends to one meeting!** 🎉

<img src="docs/images/meeting.en.png" width="860" alt="A meeting in progress: the host is speaking while Claude, Gemini and Codex listen">

</div>

## What is this

You have probably done it: ask four AIs the same question, then paste one's answer into another and ask what it thinks.

This project seats them at the same table. When you speak, they all hear you. When one of them speaks, the others hear it too. You are the host, and you hold the mute button.

Each assistant uses its own account and spends its own quota. Everyone pays for their own lunch.

## What it does

- 🎙️ **One room, four assistants.** Claude, Codex, Gemini and Muse join with accounts you already have. Invite whoever you like, including mid-meeting.
- 🙋 **Three ways to share the floor.** **Take turns** (they queue, and yield the moment you talk), **Open discussion** (they may overlap), or **Host selects** (only the one you pick may speak).
- 🔇 **Host privileges.** Mute, isolate or disconnect any one of them.
- 🗣️ **Voice commands.** Unmute and say "Claude, you go first", "Mute Gemini" or "Pause discussion".
- 📝 **Local meeting notes.** Transcribed on your machine, with no raw audio saved. You get an editable draft of key points, decisions and action items, exportable as Markdown.
- 📣 **Briefings.** A newcomer is told who is present, what the topic is, and to stay quiet unless it has something new to add.
- 🧹 **Skip repeats and brief agreements.** In Take turns, "I agree with the previous speaker" stays out of your headphones.
- 🌏 **Chinese and English.** One switch covers the interface, briefings and minutes.

## A quick look

<div align="center">

<img src="docs/images/setup.en.png" width="820" alt="Choosing which assistants join">
<br><sub>Tick who you want, then start the meeting</sub>
<br><br>

<img src="docs/images/notes.en.png" width="820" alt="Meeting notes with key points, decisions and action items above the transcript">
<br><sub>Meeting notes: key points, decisions and action items, with the transcript underneath</sub>
<br><br>

<img src="docs/images/mobile-setup.en.png" width="270" alt="The setup page at phone width">
&nbsp;&nbsp;&nbsp;
<img src="docs/images/mobile.en.png" width="270" alt="A meeting at phone width">
<br><sub>It fits a phone-sized window too</sub>

</div>

## Quick start

You need Windows, Python 3.12, [uv](https://docs.astral.sh/uv/), Node.js 22 and Chrome. Open PowerShell in the repository root:

```powershell
uv sync --locked
npm ci --ignore-scripts
.\.venv\Scripts\python.exe -m scripts.install_voice   # downloads the local speech models
.\.venv\Scripts\python.exe -m server.app
```

Then open <http://127.0.0.1:8721/?lang=en> in Chrome or Edge.

## Run a meeting

1. Open **Accounts** (top right), choose how each assistant connects, and sign in.
2. Tick the assistants you want and click **Start meeting**. You join muted, so nothing embarrassing happens yet.
3. Click **Unmute** and talk. They take it from there.

Connection details, audio channels and troubleshooting for every assistant live in the [user guide](docs/USER_GUIDE.md). It is long, thorough, and mostly in Chinese.

## Limitations

- **Windows only, for now.** Speech synthesis and desktop-client control use Windows APIs. Mac users are welcome to watch.
- **Calls use each provider's quota** and may show up in each provider's chat history. This project has no say over their billing.
- **The server listens on `127.0.0.1` only.** Use it on your own computer and do not forward the port.
- **Meeting notes are off by default.** When on, transcription runs locally, text stays in your browser, and raw audio is never written to disk.
- **Several connections are experimental**, including Gemini Live, the dedicated Muse window and automatic Claude Desktop access. They depend on each provider's web page or client, so a redesign on their side may need a fix on this one.

## FAQ

**Will they argue?**<br>
In Open discussion they can talk at the same time. If that gets loud, click **Pause discussion** or go back to Take turns.

**Do I need API keys?**<br>
No. Every assistant signs in through its official client or website with your own account. Sign-in state stays on your computer.

**Why headphones?**<br>
Otherwise an assistant hears its own voice coming out of your speakers and politely answers itself.

## Layout

```
frontend/    The meeting page. Plain JS and Web Audio, no build step
server/      Local aiohttp server
adapters/    One connector per assistant: Codex RTC, Gemini Live, Claude Desktop, dedicated Chrome windows
conference/  Room state, account binding, local speech recognition
storage/     Local account binding (SQLite)
scripts/     Model installer and channel checks
tests/       Python unit tests and Playwright browser tests
docs/        User guide, measurements and design research
```

## Tests

```powershell
.\.venv\Scripts\python.exe -B -m unittest discover -s tests
npm test
```

Currently 106 Python tests and 53 browser tests, all on synthetic audio and mock accounts. No real AI is disturbed.

## License

[MIT](LICENSE). Use it and change it as you like; just keep the copyright notice.

## If you like it

If this finally taught your AIs how to hold a meeting, leave a ⭐. Fork it to tinker, Watch it for updates, and open an [issue](https://github.com/ungrandroi/Brainstorm-With-ALL-Your-Friends/issues) when something breaks.

<br>

---

</details>

<details open>
<summary><b>简体中文</b></summary>

<br>

<div align="center">

<img src="docs/images/meeting.png" width="860" alt="会议进行中：主持人正在发言，Claude、Codex 和 Gemini 在旁听">

</div>

## 这是什么

你大概也干过这种事：同一个问题分别问四个 AI，再把甲的回答复制给乙，问它「你怎么看」。

这个项目把它们请到同一张桌子上。你开口，它们都听得见；它们开口，彼此也听得见。你是主持人，手里有静音键。

它们各用各的账号，各花各的额度。AA 制。

## 能做什么

- 🎙️ **一个会议室，四位助手**　Claude、Codex、Gemini、Muse，用你已有的账号接入，想请谁请谁，中途也能加人
- 🙋 **三种发言模式**　智能轮流（排队发言，你一开口它们就让麦）、自由讨论（可以同时说）、主持人点名（只有被点到的能说）
- 🔇 **主持人特权**　静音、隔离、断开，逐个生效
- 🗣️ **动口不动手**　开麦说「克劳德，你先说」「杰米尼，先静音」「大家先暂停一下」
- 📝 **本地会议记录**　在本机转写，不保存原始音频。会后自动出一份要点、决定、待办的草稿，可编辑，可导出 Markdown
- 📣 **入会说明**　新助手进来时，自动告诉它谁在场、议题是什么、没有新观点就别接话
- 🧹 **过滤复述和附和**　智能轮流时，「我同意楼上的观点」这种话会被拦在耳机外面
- 🌏 **中英双语**　界面、入会说明和纪要一键切换

## 界面一览

<div align="center">

<img src="docs/images/setup.png" width="820" alt="勾选参会助手">
<br><sub>勾选要请的助手，发起会议</sub>
<br><br>

<img src="docs/images/notes.png" width="820" alt="会议记录：上方是要点、决定和待办，下方是发言原文">
<br><sub>会议记录：要点、决定、待办在上，发言原文在下</sub>
<br><br>

<img src="docs/images/mobile-setup.png" width="270" alt="手机宽度下的选人页面">
&nbsp;&nbsp;&nbsp;
<img src="docs/images/mobile.png" width="270" alt="手机宽度下的会议界面">
<br><sub>手机大小的窗口也放得下</sub>

</div>

## 快速开始

需要 Windows、Python 3.12、[uv](https://docs.astral.sh/uv/)、Node.js 22 和 Chrome。在仓库根目录打开 PowerShell：

```powershell
uv sync --locked
npm ci --ignore-scripts
.\.venv\Scripts\python.exe -m scripts.install_voice   # 下载本地语音识别模型
.\.venv\Scripts\python.exe -m server.app
```

然后在 Chrome 或 Edge 打开 <http://127.0.0.1:8721/>。

## 开一场会

1. 点右上角 **账号设置**，给要请的助手选好接入方式并登录。
2. 勾选参会助手，点 **发起会议**。入会时你是静音的，不用慌。
3. 点 **开麦**，说话。剩下的交给它们。

每位助手的接入细节、音频通道、排障办法都在[使用手册](docs/USER_GUIDE.md)里，很长，但很全。

## 限制

- **目前只支持 Windows。** 语音合成和桌面客户端控制用的是 Windows 接口。Mac 用户可以先围观。
- **通话会消耗各家账号的额度**，对话也可能出现在各家的历史记录里。本项目管不了它们的账单。
- **服务只监听 `127.0.0.1`。** 请只在自己的电脑上用，不要转发端口。
- **会议记录默认关闭。** 打开后在本机转写，文字存在浏览器里，原始音频不落盘。
- **有几种接入方式是实验功能**，包括 Gemini Live、Muse 专用窗口和 Claude 桌面版自动接入。它们依赖各家的网页和客户端，对方一改版，这边可能就得跟着修。

## 常见问题

**它们会吵起来吗？**<br>
自由讨论模式下会同时说话。受不了就点「暂停讨论」，或者切回智能轮流。

**需要 API Key 吗？**<br>
不需要。都是用你自己的账号，走官方客户端或网页登录。登录状态只留在你这台电脑上。

**为什么要戴耳机？**<br>
不然助手会听到自己的声音从扬声器里出来，然后认真地回答自己。

## 项目结构

```
frontend/    会议页面。原生 JS + Web Audio，没有构建步骤
server/      本机 aiohttp 服务
adapters/    各助手的接入：Codex RTC、Gemini Live、Claude 桌面版、专用 Chrome 窗口
conference/  房间状态、账号绑定、本地语音识别
storage/     本机账号绑定（SQLite）
scripts/     模型安装与线路自检
tests/       Python 单元测试和 Playwright 浏览器测试
docs/        使用手册、测量数据和设计调研
```

## 测试

```powershell
.\.venv\Scripts\python.exe -B -m unittest discover -s tests
npm test
```

目前是 106 项 Python 测试加 53 项浏览器测试，全部用合成音轨和模拟账号，不会打扰任何真实的 AI。

## 许可证

[MIT](LICENSE)。随便用，随便改，保留版权声明就行。

## 喜欢的话

如果它让你的 AI 们终于学会了开会，点个 ⭐ 吧。想改就 Fork，想追更新就 Watch，发现问题欢迎提 [Issue](https://github.com/ungrandroi/Brainstorm-With-ALL-Your-Friends/issues)。

</details>
