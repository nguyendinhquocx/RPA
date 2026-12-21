# Ui.Vision RPA — fork with project-local macros, Vietnamese UI and MCP image attachments

**Automate websites and desktop applications with macros, JavaScript, or an AI assistant.** Ui.Vision combines browser automation, OCR and image recognition, with an MCP server that lets AI agents create, edit and run reusable macros in your browser.

This repository is a fork of the open-source [Ui.Vision RPA extension](https://ui.vision/rpa). It keeps upstream's install-from-store usage and adds: Vietnamese-localized UI, macros stored as real project files, an AI sidebar chat with attachments and conversation persistence, and MCP `send_chat` with real image attachments. See [What this fork changes](#what-this-fork-changes).

[Install the extension](#get-started) · [Connect an AI assistant with MCP](#connect-an-ai-assistant-with-mcp) · [Fork changes](#what-this-fork-changes) · [API reference](https://ui.vision/ai/ai-system-prompt) · [User forum](https://forum.ui.vision)

## What this fork changes

- **Vietnamese UI, calm restyle.** Settings, dashboard, side panel and the Docs tab are localized to Vietnamese (no language toggle by design) with a calmer visual pass.
- **Project-local macro storage.** Macros live as real `.js` files under `macro/` in the repository root and sync with your cloud drive; the sidebar assistant, MCP clients and Desktop automation read the same source. Details: [project-local macro storage](#project-local-macro-storage-fork-only).
- **AI sidebar chat with attachments and persistent sessions.** Attach images and text files to a chat turn (byte-based caps, pending chips, real ingest abort). Conversations persist as named sessions across restarts — rename, switch, export (Markdown/JSON) or delete them from the session panel. Storage quota trimming keeps text and drops images first, never splitting a tool call from its result.
- **Macro file tools + recoverable Trash.** The sidebar agent can list, read, create, update, rename and delete macro files under the project macro folder; deletions go to a guarded Trash and can be restored, exports never overwrite existing files.
- **AGENTS.md + Skills context (XFile).** A project-root `AGENTS.md` (seeded once, revision-guarded edits) and a `skills/` folder (catalog injected per turn, full `SKILL.md`/assets read on demand, create/update/delete/restore via tools) give the agent durable project rules and reusable workflows. Both are browsable in the Files tab tree and editable in the Macro tab.
- **Composer pane surface.** Paste images/text or drop files anywhere in the AI Chat pane; composer focus follows explicit tab/pane clicks and your own sends, never on panel restore or bridge-sent messages.
- **MCP `send_chat` with image attachments.** The MCP bridge reads an image file (PNG/JPEG/GIF/WebP, ≤2.5 MiB decoded) and forwards real image data to the chat agent; old extensions fail closed instead of silently dropping the image.
- **In-extension documentation.** A Docs tab with a Vietnamese getting-started guide, `uiv.*` usage, MCP pairing and troubleshooting.
- **Spec-driven development artifacts.** Feature specs, review evidence and archive receipts live under `docs/specs/` (`SPEC-*.md` + receipt + index).

Nothing above changes upstream's store installs: if you only want to use Ui.Vision, [install it from the stores](#get-started) and ignore this fork.

## What can you automate?

- **Browser tasks:** fill forms, extract web data, download reports and repeat workflows in your existing browser session.
- **Website testing:** record and replay interactions, use Selenium IDE commands, and run checks with different input data.
- **Visual tasks:** find on-screen text with OCR and locate controls by image when HTML selectors are unavailable.
- **Desktop workflows:** automate applications and remote desktop interfaces using visual recognition and mouse and keyboard input. Desktop automation requires the additional Ui.Vision desktop components (XModules).
- **AI-assisted automation:** ask the built-in AI assistant or an external MCP client to write and run macros, then inspect the resulting script, logs and screenshots.

Use the macro recorder and command table, write JavaScript with the `uiv.*` API, or let an AI assistant author the macro. The resulting automation can be saved and run again.

## Get started

Install the browser extension; you do not need to build this repository:

- [Chrome Web Store](https://chrome.google.com/webstore/detail/uivision-rpa/gcbalfbdmfieckjlnblleoemohcganoc) (upstream build)
- [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/uivision-rpa/goapmjinbaeomoemgdcnnhoedopjnddd) (upstream build)
- [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/rpa/) (upstream build)

To run this fork instead, build it from source: [Build from source](#build-from-source), then load `dist/` (Chrome/Edge) or `dist_ff/` (Firefox) via `chrome://extensions` → "Load unpacked".

> [!NOTE]
> The fork intentionally diverges from upstream: store builds and fork builds should not be mixed, and fork runtime data (`macro/`, `datasources/`, `screenshots/`, …) is excluded from Git by `.gitignore`.

For desktop input and additional native capabilities, see the [XModules installation guide](https://ui.vision/rpa/x). The extension is open source and free for personal and commercial use. See the [Ui.Vision website](https://ui.vision/) for desktop components and available editions.

## Connect an AI assistant with MCP

Ui.Vision provides a **Model Context Protocol (MCP) server** through the `uivision-mcp-bridge` package. It connects MCP clients such as Claude Code, Claude Desktop and Cursor to the Ui.Vision browser extension.

An agent can inspect a page, create or edit a macro, run it, and use logs and screenshots to check the result. The automation executes through Ui.Vision in your browser.

Start with the [MCP setup guide](https://ui.vision/mcp). The installer command is:

```bash
npx uivision-mcp-bridge --setup
```

The installer registers Ui.Vision with supported MCP clients found on your machine. Then enable the MCP bridge in **Ui.Vision → Settings → AI**, complete the connection steps in the guide, and restart your MCP client. Node.js and npm are required to run the installer.

For a first task, ask your connected assistant:

> Use Ui.Vision to open https://example.com, read the page heading, and save a reusable macro for this task.

In this fork the chat tool also accepts `image_path` — an absolute path to an image file (PNG/JPEG/GIF/WebP, ≤2.5 MiB decoded). The bridge reads the file locally (magic-byte checks, bounded reads), and the chat model actually sees the image. If the connected extension does not advertise image support, the call fails closed with an error instead of dropping the image silently.

See [mcp/README.md](mcp/README.md) for bridge source, configuration and troubleshooting.

## JavaScript automation and documentation for AI assistants

The `uiv.*` JavaScript API covers page elements, visual matching, OCR, browser and desktop input, screenshots, tabs, CSV files and downloads. Ui.Vision macros execute sequentially: write API calls without `async` or `await`.

When asking an AI assistant to write a macro, give it the API reference below so it uses Ui.Vision's supported methods and runtime conventions.

- [Ui.Vision JavaScript API and AI authoring guide](https://ui.vision/ai/ai-system-prompt): API syntax and automation recipes used by the built-in assistant.
- [Plain-text reference for AI assistants](https://ui.vision/llms-full.txt): documentation that can be supplied directly as context.
- [Classic command-to-JavaScript mapping](uiv-commands.md): `uiv.*` equivalents and the `uiv.run('command', 'target', 'value')` bridge for classic commands.
- [Selenium IDE command reference](https://ui.vision/rpa/docs/selenium-ide/): documentation for command-table macros.

## Help and support

Ask questions and share automation examples in the [Ui.Vision user forum](https://forum.ui.vision), where users, support staff and developers participate.

## Build from source

Building the extension is _not_ required if you "only" want to use the upstream build.

The project uses Node V20.11.1 and NPM V10.2.4.

### Build the extension bundle

```bash
npm i -f
npm run build
```

`npm run build` creates the Chrome/Edge build in `dist`, `npm run build-ff` creates the Firefox build in `dist_ff`.

### Develop

```bash
npm i -f
npm start
```

Use `npm run start-ff` for the Firefox variant. Both run webpack in watch mode, so the bundles in `dist` (Chrome/Edge) and `dist_ff` (Firefox) are rebuilt on every change.

Once done, the ready-to-use extension code appears in the `/dist` directory (Chrome, Edge) or `/dist_ff` directory (Firefox). Load it via `chrome://extensions` → "Load unpacked" (Chrome/Edge) or `about:debugging` → "Load Temporary Add-on" (Firefox).

### Useful scripts and gates for fork development

- `npm run verify:catalog` — keeps `src/services/mcp_bridge/tool_catalog.ts` in two-way sync with the bridge tool definitions; run it after changing either side.
- `node scripts/i18n-audit.js` — Vietnamese localization audit with a mutation self-test.
- `docs/specs/` — feature specs with review evidence and archive receipts; `docs/specs/INDEX.md` is the entry point.

## Project-local macro storage (fork only)

Macros can be stored as real files in the project so the sidebar assistant and MCP clients use the same source and a sync client can replicate it:

1. In **Settings → Desktop Automation → Setup**, set **Home directory** to this repository root.
2. In **Settings → General**, select **Hard Drive** storage. The extension's macro directory is `<repo-root>/macro/`; JavaScript macros are plain `.js` files.

This fork seeds missing bundled Welcome/JavaScript demo macros without overwriting files already in `macro/`. Existing macros in Browser storage and legacy XFile `macros/` folders are not migrated or deleted. If extension settings are reset or the project is opened on another computer, set Home directory to the repository root again and select Hard Drive. On a fresh Chrome install the fork selects Hard Drive storage automatically once when the native host and home folder probe successfully; when the host is missing it falls back to Browser storage and never flips on its own later.

Runtime data is intentionally sync-client-managed but excluded from Git by `.gitignore` (`macro/`, legacy `macros/`, `settings.json`, `keys.json`, `datasources/`, `images/`, `screenshots/`). Do not force-add these files to the public repository.

## Repository layout

- `src/` — the extension source (React UI, side panel, macro player, commands, AI chat)
- `extension/` — static extension assets and `manifest.json` (Manifest V3)
- `mcp/` — the MCP bridge (`uivision-mcp-bridge.js`, bounded `image_path_reader.js`), which lets Claude Code and other MCP clients drive the chat and macros; see [mcp/README.md](mcp/README.md)
- `docs/specs/` — feature specs, review evidence, archive receipts and the index
- `scripts/` — dev gates: tool-catalog verification, i18n audit
- `uat/` — user-acceptance screenshots produced by the external CDP harness (not required to build)
- `dist/`, `dist_ff/` — build output for Chrome/Edge and Firefox

## License

See [LICENSE.txt](LICENSE.txt) for the extension license terms inherited from upstream.
