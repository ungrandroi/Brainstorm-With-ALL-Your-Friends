<div align="center">

<img src="frontend/icon.svg" width="76" alt="">

# Brainstorm With ALL Your Friends

**Put Claude, Codex, Gemini and Muse in one voice meeting.**<br>
You host, they take turns. No more playing messenger between four browser tabs.

[简体中文](README.md) · **English** · [User guide](docs/USER_GUIDE.md)

[![Stars](https://img.shields.io/github/stars/ungrandroi/Brainstorm-With-ALL-Your-Friends?style=flat-square&logo=github&label=Stars&color=5747df)](https://github.com/ungrandroi/Brainstorm-With-ALL-Your-Friends/stargazers)
[![Forks](https://img.shields.io/github/forks/ungrandroi/Brainstorm-With-ALL-Your-Friends?style=flat-square&logo=github&label=Forks&color=5747df)](https://github.com/ungrandroi/Brainstorm-With-ALL-Your-Friends/forks)
[![Watchers](https://img.shields.io/github/watchers/ungrandroi/Brainstorm-With-ALL-Your-Friends?style=flat-square&logo=github&label=Watch&color=5747df)](https://github.com/ungrandroi/Brainstorm-With-ALL-Your-Friends/watchers)
[![Last commit](https://img.shields.io/github/last-commit/ungrandroi/Brainstorm-With-ALL-Your-Friends?style=flat-square&color=19b88d)](https://github.com/ungrandroi/Brainstorm-With-ALL-Your-Friends/commits/main)
[![License: MIT](https://img.shields.io/badge/License-MIT-19b88d?style=flat-square)](LICENSE)
![Windows](https://img.shields.io/badge/Windows-only%20for%20now-657089?style=flat-square)
![Python 3.12](https://img.shields.io/badge/Python-3.12-657089?style=flat-square&logo=python&logoColor=white)
![Node.js 22](https://img.shields.io/badge/Node.js-22-657089?style=flat-square&logo=nodedotjs&logoColor=white)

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

| Pick who joins | Meeting notes |
| :---: | :---: |
| <img src="docs/images/setup.en.png" alt="Choosing assistants" width="420"> | <img src="docs/images/notes.en.png" alt="Notes and minutes" width="420"> |

It works on a narrow screen too:

<img src="docs/images/mobile.en.png" alt="The meeting at phone width" width="250">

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

## The fine print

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
