# OpsPilot

A personal assistant for technical operations. It reads your work conversations, finds requests, promises, approvals, blockers and deadlines, and shows what needs you today. It runs on your own computer.

- **An agent** that explains, simplifies and sorts your work in the background, using your own NVIDIA NIM, Claude, ChatGPT or Gemini key. [More](#give-the-agent-an-ai)
- **A plan for the day** that reshapes itself as WhatsApp and Gmail replies come in, and shows when you are free. [More](#the-agent-and-your-day)
- **Voice and text**, both ways.
- **A read-only connector**, so you can ask Claude, ChatGPT or Gemini about your work. [More](#use-opspilot-inside-claude-chatgpt-or-gemini)
- **It never sends anything.** You copy and send every message yourself. [More](#what-it-will-never-do)

It also works without an AI key.

## Install on Windows

1. Download [OpsPilot-Setup.exe](https://github.com/ParthGawli37/opspilot/releases/latest/download/OpsPilot-Setup.exe).
2. Open it. OpsPilot installs in under a minute, puts an icon in the tray and opens.

Or paste this one line into Command Prompt or PowerShell. It downloads the same installer, installs it and opens OpsPilot:

```
powershell -c "irm https://raw.githubusercontent.com/ParthGawli37/opspilot/main/install.ps1 | iex"
```

Nothing else needs installing, and no administrator rights are needed. The installer is not signed, so Windows may show a blue "Windows protected your PC" box. Choose **More info**, then **Run anyway**. It is built from this code by [GitHub Actions](https://github.com/ParthGawli37/opspilot/actions).

If the command stops with an error, use the download in step 1 instead. It is the same installer. Right after a new version is published, it takes about 5 minutes to become available.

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

OpsPilot needs no AI key and starts without one. The day plan, reminders, to-do list and speech all work, and the agent answers simple questions such as "What should I do first?". Its built-in reader runs on your computer, costs nothing and recognises common phrasing in English and in Hindi written with English letters. It will miss unusual wording, and it does not read Hindi script, summarise long threads or search the web.

## Give the agent an AI

On the **Connections** page, under **AI for the agent**, choose a service, paste your own key and press **Save and test**. The key is stored encrypted on your computer.

| Service | Good to know |
|---|---|
| NVIDIA NIM | Free to try for development, with limits on how often you can ask. No web research. |
| Claude | Can also research the web. The default model needs 30-day data retention. A Claude subscription does not include API use. |
| ChatGPT (OpenAI) | Can also research the web. A ChatGPT subscription does not include API use. |
| Gemini | On the free tier, Google may use what you send to improve its products, and people may read it. |

The messages it reads are sent to the service you chose, and to no other. With no key, nothing is sent.

## The agent and your day

- It works in the background. It reads new messages, explains each task in plain words, breaks it into steps, estimates the time, prepares follow-up messages and sets aside what can wait. You can bring anything back.
- **Your day** puts the work in time slots around meetings mentioned in your messages, lunch and breaks, and shows when you are free. It changes by itself when a reply comes in or you finish something. **Change my hours** sets your start, lunch and finish.
- Type to the agent, or press **Talk to the agent** and speak. It answers on the page and aloud. It understands English, Hindi and Marathi speech; accuracy varies.
- Finishing, cancelling or changing a task needs your click or your "yes". It cannot send anything to anyone.

The first time you speak, OpsPilot downloads a speech model of about 80 MB from Hugging Face. After that, speech is turned into text on your computer and recordings are not saved or sent. The text of what you said goes to the AI service you chose, like anything you type.

## Use OpsPilot inside Claude, ChatGPT or Gemini

Turn on **Use OpsPilot in other assistants** on the Connections page. It shows the steps and the exact command for each app:

- **Claude Desktop:** download the OpsPilot extension there and open it.
- **Claude Code, the ChatGPT desktop app, Codex and Gemini CLI:** add the address `http://127.0.0.1:4317/mcp`.

The connector can only read. It cannot change a task or send a message. What the assistant looks up is sent to the company behind it. While it is on, other programs on this computer can read your OpsPilot data the same way. OpsPilot has to be running.

The ChatGPT and Gemini websites cannot reach it, because it is only available on your own computer.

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
| Reading messages with AI | `server/ai.ts`, `server/reader.ts` |
| Reading messages without AI | `server/extract-rules.ts` |
| Ranking, vendor status, project health, reports | `server/views.ts` |
| Questions, drafts, research | `server/assistant.ts` |
| AI services | `server/providers.ts` |
| Agent and what it sets aside | `server/agent.ts`, `server/notes.ts` |
| Day plan | `server/plan.ts` |
| Speech | `server/voice.ts`, `web/voice.ts`, `web/voice-worker.ts` |
| Connector for other assistants | `server/mcp.ts`, `server/tools.ts`, `server/lookups.ts`, `server/mcp-stdio.ts` |
| Sources | `server/connectors/` |
| Database | `server/db.ts` (SQLite, built into Node) |
| Screens | `web/` (React) |
| Windows tray | `windows/tray.ps1` |
| Windows installer | `windows/package.mjs`, `windows/installer.nsi`, and `install.ps1`, which runs `windows/install.ps1`. Publishing a release with a new tag, such as `v0.2.0`, tests the installer and attaches it. |

`npm test` runs the tests and `npm run typecheck` checks the types.
