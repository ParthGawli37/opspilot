# OpsPilot

A personal assistant for technical operations. It reads your work conversations, finds requests, promises, approvals, blockers and deadlines, and shows what needs you today. It runs on your own computer.

## Install on Windows

1. Download [OpsPilot-Setup.exe](https://github.com/ParthGawli37/opspilot/releases/latest/download/OpsPilot-Setup.exe).
2. Open it. OpsPilot installs in under a minute, puts an icon in the tray and opens.

Or paste this one line into Command Prompt or PowerShell. It downloads the same installer, installs it and opens OpsPilot:

```
powershell -c "irm https://raw.githubusercontent.com/ParthGawli37/opspilot/main/install.ps1 | iex"
```

Nothing else needs installing, and no administrator rights are needed. The installer is not signed, so Windows may show a blue "Windows protected your PC" box. Choose **More info**, then **Run anyway**. It is built from this code by [GitHub Actions](https://github.com/ParthGawli37/opspilot/actions).

To update, do the same again. To remove it, use Windows Settings, Apps. Your data stays unless you choose to delete it too.

- Click the tray icon to open OpsPilot. If you cannot see it, look under the small arrow next to the clock; you can drag it out to keep it visible.
- Right-click for Reminders, Review, **Start with Windows**, **Show in Start menu**, Start again and Quit.
- Reminders pop up from the tray even when the page is closed.
- OpsPilot only watches while it is running.

## Connect your sources

Everything is on the **Connections** page. Do these in order:

1. **Your name**, as it appears in chats, so OpsPilot knows which messages are yours.
2. **Vendors and projects** (on the Vendors page). Conversations that mention them are linked automatically.
3. **WhatsApp.** Import exported chats, or watch live.
4. **Gmail.** One Google sign-in setup covers all your addresses. While the Google project is in "Testing", Google may ask you to sign in again every week or so.
5. **GitHub.** Add each account or organisation with its own fine-grained, read-only token.
6. **ClickUp.** Paste a personal token.

## Without an AI key

OpsPilot needs no AI key and starts without one. Its built-in reader runs on your computer, costs nothing and recognises common phrasing in English and in Hindi written with English letters. It will miss unusual wording, and it does not read Hindi script, summarise long threads or search the web.

You can add a Claude API key later, at the bottom of the Connections page. Message text is then sent to Anthropic and billed to your API account. The default model, `claude-opus-5-6`, requires 30-day data retention.

## Arrange the screen

- Drag a panel by its title to move it, and by its corner to resize it.
- The arrow on a panel collapses it to an icon at the top. The panel beside it takes the space. Click the icon to open it where it was.
- Drop a panel on the navigation bar to keep it one click away, or drag anything from the bar onto the dashboard.
- Every Gmail address, GitHub account and ClickUp login, WhatsApp, and each watched chat has its own panel.
- **Arrange** on each panel does the same from the keyboard, and **Reset layout** puts everything back.

The to-do list and reminders build themselves from deadlines, follow-ups and unanswered questions. Ticking your own task completes it, ticking a follow-up sets the next date, and unticking undoes either.

## What it will never do

- Send, reply, forward, react, edit or delete in any connected account. Connectors have no function for it, and Gmail access is read-only at Google's side.
- Mark work done, approved or rescheduled because of a message. Those wait on the **Review** page with the exact words as evidence.
- Keep a finding whose quote is not in the original message.
- Change or delete a source message or an activity log entry. The database refuses both.

## WhatsApp, in plain terms

Live watching is experimental. It opens WhatsApp Web in a visible Chrome or Edge window that you sign in to. WhatsApp's terms restrict automated use, so there is some risk to your account, and OpsPilot makes no attempt to hide that Chrome is automated.

It never opens a chat, because that would send read receipts. This has two effects:

- From the chat list it sees only the latest message of each chat you picked, checked about every 20 seconds. If several arrive together, it can miss the earlier ones.
- When you open a chat in that window yourself, it reads all the messages shown there.

Images and files in live chats are not read yet. Use Export chat with media for those. If WhatsApp changes its page, fix `server/connectors/whatsapp-page.ts`.

## Your data

Everything is in `%LOCALAPPDATA%\OpsPilot\live` (or `data/live` when run from source): the database, original documents, the WhatsApp sign-in and `secret.key`, which unlocks your saved credentials. Anyone who can read that folder can read your messages, so keep it private and back it up. To keep the key elsewhere, set `OPSPILOT_KEY` to 64 hex characters before the first start.

The page is only reachable from this computer. There is no login, so anyone using your computer account can open it.

## Run from source

You need [Node.js](https://nodejs.org) 22.18 or newer.

```
npm install
npm run demo     # sample data, at http://localhost:4318
npm start        # your own workspace, at http://localhost:4317
```

On Windows, `OpsPilot.cmd` does this and starts the tray icon.

## How it is built

| Part | Where |
|---|---|
| Rules: deadlines, duplicates, follow-ups, dependencies, reviews | `server/engine.ts`, `server/time.ts` |
| Reading messages with Claude | `server/ai.ts`, `server/reader.ts` |
| Reading messages without Claude | `server/extract-rules.ts` |
| Ranking, vendor status, project health, reports | `server/views.ts` |
| Questions, drafts, research | `server/assistant.ts` |
| Sources | `server/connectors/` |
| Database | `server/db.ts` (SQLite, built into Node) |
| Screens | `web/` (React) |
| Windows tray | `windows/tray.ps1` |
| Windows installer | `windows/package.mjs`, `windows/installer.nsi`. Publishing a release with a new tag, such as `v0.1.0`, tests the installer and attaches it. |

`npm test` runs the tests and `npm run typecheck` checks the types.
