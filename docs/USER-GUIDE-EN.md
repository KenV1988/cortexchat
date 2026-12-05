# CortexChat user guide

CortexChat is an AI assistant that runs on your own computer. Your
conversations, memories and documents stay on this computer. A cloud model
is used only if you add its key yourself, and each such reply is marked
**cloud**.

## First start

The first-run screen asks for your language, checks your computer, and
helps you get a local model:

1. **Ollama.** CortexChat runs local models through Ollama
   (https://ollama.com). If it is missing, install it and press *Check again*.
2. **A model.** Pick one the screen recommends for your computer. The
   download size is shown and nothing downloads until you confirm.
3. **A test reply.** Proves the model answers.

You can change all of this later in **Settings** and **Models**.

## Chatting

- **New chat** (Ctrl+Shift+O). Type and press Enter; Shift+Enter starts a
  new line. **Stop** ends a reply; what was written is kept.
- Under each reply you can copy it, **regenerate** it, open **sources**, or
  save it as a file. **Edit message** changes what you asked; earlier versions
  stay available through the version switcher. **Continue in a new
  conversation from here** branches off at that point.
- The badge under a reply shows which model answered and whether it ran
  **locally** or in the **cloud**.
- **Temporary chat** leaves nothing behind: no history, no memory.
- **Find** in a conversation: Ctrl+Shift+F. **Search** everything: Ctrl+K.
  In a long conversation (over 40 messages) only the messages near the
  screen are drawn, so the browser's own find (Ctrl+F) sees only those;
  Ctrl+Shift+F searches all of them.
- **Copy:** each message is copied as it was stored (a reply as Markdown, a
  prompt word for word). Long messages keep a visible **Copy** button; code
  blocks have one at the top and, when long, at the end.
- **Math** written as `$...$`, `$$...$$`, `\(...\)` or `\[...\]` is shown
  as a formula. A lone price such as "$5" stays text.
- **Titles** are made from your first message, without a model. Editing the
  first message updates the title unless you renamed the conversation.
- **Revise a generated file** by asking, e.g. "add VAT calculations to the
  spreadsheet", or with **Revise...** under the file. A new version is made
  from the file's description; the original is kept. Numbers the model typed
  are pointed out as not calculated by the application.

## Conversations

The sidebar lists conversations by date, with folders you create. *Manage conversations*
opens a page for archiving, pinning, moving, exporting (Markdown or JSON),
importing and restoring deleted conversations. A deleted conversation can be
restored for 10 minutes.

## Memory

CortexChat can remember facts you tell it ("remember that …") and things it
learns from conversations. **Memory** shows everything it holds, where each
item came from, and lets you correct, pin or delete it. You can turn memory
off for the whole app or for one conversation, or mark a conversation
*don't learn*. Passwords and keys are never stored.

## Knowledge and files

- **Knowledge:** create a collection, add files (PDF, Word, Excel,
  PowerPoint, OpenDocument, text, code, pictures with text). Ask in a chat
  with the collection selected; answers point to the passages they were
  given (**S1**, **S2** …). A folder on your computer can be watched so
  changes are picked up.
- **Attach** a file to one message with the paper clip, by dragging, or by
  pasting a picture.
- **Files:** documents CortexChat generated for you (Word, Excel, PowerPoint,
  PDF, text). Each new generation is a new version; nothing is overwritten.
- Spreadsheet sums, averages and finance calculations are computed exactly
  by the application, not by the model.

## Agents and research

**Agents** carry out tasks with tools (files in a folder you choose, Git,
programs) and ask before anything that changes something. Programs run under
your Windows account; they are not isolated from the rest of your computer.
**Research** searches the internet only if you configured a search service and
switched on internet for that task.

## Settings worth knowing

- Language, theme (light, dark, system) and higher contrast.
- Local AI: which model, how much it may read at once, whether CortexChat
  starts Ollama.
- Privacy: **offline mode** stops every request to the internet made by
  CortexChat (it does not cut the computer off the network).
- Keys for cloud models are stored encrypted by Windows, not in a file.
- **Backup and restore** of all your data (see `BACKUP-RESTORE.md`).
- Desktop app: tray icon, keep running when closed, start with Windows —
  all off until you switch them on.

## Keyboard shortcuts

Ctrl+/ shows them all. Most used: Ctrl+K search, Ctrl+Shift+O new chat,
Ctrl+B sidebar, Ctrl+, settings, Shift+Esc back to the message box.

## When something goes wrong

Error messages say what happened and what to try. For installation
problems see `WINDOWS-INSTALLATION.md` (Troubleshooting).
