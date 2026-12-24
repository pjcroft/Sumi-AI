<p align="center"><img src="screenshots/page-banner.jpg" width="100%" alt="Sumi — an open ink circle with a moss-green dot. Your models. Your machine. Your OK."></p>

# Sumi

**A desktop AI chat and agent harness for macOS and Linux that I built.** Bring whichever model you like, hand it real tools, and it asks before it changes anything.

Free and open source · Electron, React, TypeScript

![Sumi fixing a time zone bug, with project folders in the sidebar](screenshots/chat.jpg)

## Looking is free, changing needs your OK

Every tool is filed as `read`, `write`, `exec` or `mcp`. Out of the box reads run, and the other three stop and wait. Approvals are a checkpoint, not a sandbox: an approved command runs as you.

![Sumi waiting for approval before running a command](screenshots/approval.jpg)

## Bring your own model

Sign in with a Claude or ChatGPT plan, paste an OpenRouter or OpenAI key, or point it at a model on your own hardware.

![Illustration: several model providers feeding one message box](screenshots/page-models.jpg)

## It works where your stuff is

![Illustration: Sumi connected to local files, SSH, SMB, Tailscale, web search and MCP servers](screenshots/page-reach.jpg)

## A closer look

| | |
|---|---|
| ![Provider settings](screenshots/settings.jpg) | ![Usage tracking](screenshots/usage.jpg) |
| Providers in one place | Usage per source |
| ![Attached documents](screenshots/docs.jpg) | ![Context compaction](screenshots/compact.jpg) |
| Documents are read on your machine | Long chats get folded, not forgotten |

*Screenshots show the real interface with made-up data.*

## Features

- **Providers & subscriptions**: OpenRouter, OpenAI, OpenAI Codex (API key via Responses API), Anthropic (OpenAI-compat), Ollama, LM Studio / AnythingLLM, or any OpenAI-compatible URL, plus Claude Pro/Max and ChatGPT Plus/Pro subscription sign-ins and per-source usage tracking.
- **Projects & threads**: Slim left glass icon rail opening floating drawers for Chats, Projects, and Search (`⌘K`), with collapsible project folders, right-click rename/delete, and automatic or manual context compaction.
- **Look & feel**: Glassy macOS-inspired layout (`03B`) with a collapsible right Diff / Tools / Chats pane (`⌘\`, docked 44 px edge handle when collapsed), Light / Dark / System mode, and 4 selectable earth palettes (**Moss & Cedar**, **Stone & Terracotta**, **Sand & Brass**, **Slate & Indigo**) in Settings.
- **Image & document attachments** 🖼📄: Paste or drag-and-drop files anywhere in the chat window — images go to vision-capable models, and documents (PDF, Word, Excel, PowerPoint, and text/code files) are extracted locally (PDFs up to 10 MB can also ride as the original file on OpenRouter / OpenAI). Up to 4 images and 4 documents per message.
- **Agent tools** (with per-category approval: `read` / `write` / `exec` / `mcp`): Local files, shell, SSH (`ssh_*`, uses your keys/agent/`~/.ssh/config`, works with Tailscale hostnames), SMB (`smbclient`), Tailscale status, HTTP fetch, and `web_search` (SearXNG).
- **MCP**: `stdio` or streamable-HTTP servers configured in Settings as JSON.
- **Security**: API keys and SMB passwords are encrypted with Electron `safeStorage` when available.

## Run

```bash
npm install
npm run dev
```

## Package

```bash
npm run dist   # dmg on macOS, AppImage + deb on Linux
```

## MCP example (Settings → MCP servers)

```json
[{"name":"fs","command":"npx","args":["-y","@modelcontextprotocol/server-filesystem","/home/me"]}]
```

## Android (Pixel / any Android 7+)

A phone build lives alongside the desktop app (Capacitor wrapper around the same UI). It supports streaming chat, model picker, image/document attachments, web search (SearXNG), and HTTP MCP servers. Local files, shell, SSH, SMB, and desktop subscription logins are desktop-only.

<p align="center"><img src="screenshots/mobile.jpg" width="320" alt="Sumi on Android"></p>

Build (needs JDK 17+, Android SDK with platform 35/36 and build-tools, `ANDROID_HOME` set):

```bash
npm install
npm run mobile:apk        # -> android/app/build/outputs/apk/debug/app-debug.apk
```

Install on the phone by copying the APK over and opening it, or with `adb install -r android/app/build/outputs/apk/debug/app-debug.apk`.
