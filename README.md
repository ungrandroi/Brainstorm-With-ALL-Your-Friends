<div align="center">

<img src="frontend/icon.svg" width="76" alt="">

# Brainstorm With ALL Your Friends

**把 Claude、Codex、Gemini 和 Muse 拉进同一场语音会议。**<br>
你当主持人，它们轮流发言。终于不用在四个标签页之间当传话筒了。

**简体中文** · [English](README.en.md) · [使用手册](docs/USER_GUIDE.md)

[![Stars](https://img.shields.io/github/stars/ungrandroi/Brainstorm-With-ALL-Your-Friends?style=flat-square&logo=github&label=Stars&color=5747df)](https://github.com/ungrandroi/Brainstorm-With-ALL-Your-Friends/stargazers)
[![Forks](https://img.shields.io/github/forks/ungrandroi/Brainstorm-With-ALL-Your-Friends?style=flat-square&logo=github&label=Forks&color=5747df)](https://github.com/ungrandroi/Brainstorm-With-ALL-Your-Friends/forks)
[![Watchers](https://img.shields.io/github/watchers/ungrandroi/Brainstorm-With-ALL-Your-Friends?style=flat-square&logo=github&label=Watch&color=5747df)](https://github.com/ungrandroi/Brainstorm-With-ALL-Your-Friends/watchers)
[![Last commit](https://img.shields.io/github/last-commit/ungrandroi/Brainstorm-With-ALL-Your-Friends?style=flat-square&color=19b88d)](https://github.com/ungrandroi/Brainstorm-With-ALL-Your-Friends/commits/main)
[![License: MIT](https://img.shields.io/badge/License-MIT-19b88d?style=flat-square)](LICENSE)
![Windows](https://img.shields.io/badge/Windows-only%20for%20now-657089?style=flat-square)
![Python 3.12](https://img.shields.io/badge/Python-3.12-657089?style=flat-square&logo=python&logoColor=white)
![Node.js 22](https://img.shields.io/badge/Node.js-22-657089?style=flat-square&logo=nodedotjs&logoColor=white)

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

| 选人入会 | 会议记录 |
| :---: | :---: |
| <img src="docs/images/setup.png" alt="选择参会助手" width="420"> | <img src="docs/images/notes.png" alt="会议记录与纪要" width="420"> |

窄屏也能用：

<img src="docs/images/mobile.png" alt="手机宽度下的会议界面" width="250">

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

## 先说清楚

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
