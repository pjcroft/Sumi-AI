<p align="center"><img src="logo.png" alt="Sumi" width="256"></p>

# Sumi

Desktop AI chat and agent harness for macOS and Linux (Electron, React, TypeScript).

Bring your own model — Claude or ChatGPT on your subscription, any model on OpenRouter, OpenAI Codex (API key), or a local model (AnythingLLM, Ollama, LM Studio) — and fit it with tools, projects, memory, and per-category approvals.

![Sumi main window](screenshots/main.png)

## Features

- **Providers & subscriptions**: OpenRouter, OpenAI, OpenAI Codex (API key via Responses API), Anthropic (OpenAI-compat), Ollama, LM Studio / AnythingLLM, or any OpenAI-compatible URL, plus Claude Pro/Max and ChatGPT Plus/Pro subscription sign-ins and per-source usage tracking.
- **Projects & threads**: Folder-tree sidebar — projects are folders with their chats nested under them, and clicking a folder folds its chats away to keep the sidebar tidy. Resizable sidebar, right-click thread rename/delete, and automatic or manual context compaction.
- **Look & feel**: Warm parchment interface, no bright white. Your messages and the composer sit in brownish grey so they stand out from the agent's replies, and tool runs collapse to a single expandable line instead of filling the thread.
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

A phone build lives alongside the desktop app (Capacitor wrapper around the same UI). It supports streaming chat, model picker, saved chats, image/document attachments, web search (SearXNG), and HTTP MCP servers. Local files, shell, SSH, SMB, and desktop subscription logins are desktop-only.

Build (needs JDK 17+, Android SDK with platform 35/36 and build-tools, `ANDROID_HOME` set):

```bash
npm install
npm run mobile:apk        # -> android/app/build/outputs/apk/debug/app-debug.apk
```

Install on the phone by copying the APK over and opening it, or with `adb install -r android/app/build/outputs/apk/debug/app-debug.apk`.
