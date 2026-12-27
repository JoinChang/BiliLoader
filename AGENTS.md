# AGENTS.md

## Project Overview

BiliLoader is a plugin loader for the Bilibili PC desktop client (Electron-based). It injects into the client's startup process and provides a plugin system with three execution contexts: main process, preload, and renderer. Includes an MCP server for debugging via Chrome DevTools Protocol.

**Language:** JavaScript (CommonJS in the main process, ES modules in the renderer)
**Runtime:** Electron (Node.js + Chromium)
**License:** MIT

## Repository Structure

```
BiliLoader/
├── packages/
│   ├── core/               # Core plugin loader (main package)
│   │   └── src/
│   │       ├── entry.js            # Main entry point
│   │       ├── renderer.js         # Renderer process init
│   │       ├── logger.js           # Logging utilities
│   │       ├── init/               # Initialization (config, preload, updater)
│   │       ├── hooks/              # Electron BrowserWindow & preload hooks
│   │       ├── plugin_loader/      # Plugin discovery & loading (manifest, main, preload, renderer)
│   │       ├── protocol_scheme/    # Custom protocol handlers
│   │       └── renderer/           # UI components, views, utils, styles
│   └── mcp/                # MCP debugging server
│       ├── index.js                # Server entry
│       ├── cdp.js                  # Chrome DevTools Protocol client
│       ├── danmaku.js              # Live danmaku WebSocket client
│       ├── tools.js                # Tool definitions & dispatch
│       └── handlers/               # Tool implementations (page, network, live, main-process)
├── plugins/                # Built-in plugins
│   ├── account-switcher/
│   ├── bililoader-extension/
│   ├── download-enhance/
│   ├── image-viewer-enhance/
│   └── theme-fix/
├── scripts/
│   ├── install.js          # Platform setup entry
│   ├── inject.js           # ASAR bootstrap
│   └── pack-release.mjs    # Version checks, syntax checks and packaging
├── tests/                  # *.test.cjs suites and shared Electron fixtures
├── .mcp.json               # MCP server configuration
└── package.json            # Root workspace
```

## Key Architecture

### Bootstrap Sequence

1. `scripts/install.js` selects the platform installer. Windows and the macOS app copy use `scripts/inject.js` to install the bootstrap in `app.asar` and preserve the client entry as `_index.js`. The Linux port uses `scripts/linux/index.js`.
2. `packages/core/src/entry.js` applies staged framework updates before initializing the runtime and IPC. It applies pending plugin changes before scanning manifests.
3. `hooks/window.js` activates main-process plugins and registers window hooks. `hooks/clientVersion.js` starts the client. The settings UI can start as soon as the DOM and plugin tasks are ready. Each renderer plugin waits for its own preload and declared dependencies.

### Plugin System

Built-in plugins live in the repository's `plugins/` directory. User plugins in `<profile>/plugins/` override built-ins with the same ID. Declare entry paths in `manifest.json` under `injects`. The client's Ajv validates manifests against `packages/core/src/plugin_loader/manifest.schema.json` during installation and startup.

- `main` — CommonJS module with full Node.js access. Register startup hooks synchronously because the client starts without awaiting plugin promises.
- `preload` — Each plugin runs in its own isolated JavaScript world. Use `ctx` for IPC, configuration and CSS injection.
- `renderer` — ES module in the client page's JavaScript world.
- `documentStart` — Runs in the client index page before plugin preloads.
- `pageScripts` — Runs in client main frames and, by default, Bilibili web frames. Set the top-level `frames` field to `"main"` to limit these scripts to client main frames.

Both `documentStart` and `pageScripts` receive only `ctx.config.get` and `ctx.config.onChange`.

#### Plugin lifecycle hooks

- **Main:** `onActivate(ctx)`, `onBiliAppReady(app, ctx)`, `onBrowserWindowCreated(window, ctx)`, `onDeactivate(ctx)`
- **Renderer:** `onReady(ctx)`, `onPageLoaded(url, ctx)`, `onPageUnloaded(url, ctx)`, `onSettingsPageLoaded(view, ctx)`

### Plugin API

Use `ctx.config` for the current plugin's settings and `ctx.assets` for renderer assets. Main registers methods with `ctx.ipc.handle`. Preload and renderer call them with `ctx.ipc.invoke`. Only the trusted client index frame receives management operations. The plugin settings view exposes `view.bind` and `view.createSettingsItem`.

Register cleanup with `ctx.onDispose`. In the renderer, `onReady` owns plugin-lifetime resources. Page hooks use a separate `ctx.signal` that aborts on navigation or plugin shutdown.

### MCP Server

Connects to Electron's CDP on a configurable port (default 9222). Provides tools for page navigation, DOM queries, JS execution, network interception, screenshots, and live danmaku capture.

## Development Commands

```bash
npm ci --ignore-scripts                     # Install test dependencies
node --test                                 # All regression tests
node scripts/pack-release.mjs --check-only  # Versions, JS syntax and regression tests
npm run setup                               # Install into the client
```

Electron loads the source files directly. For startup or injection changes, use an isolated client copy with a temporary `BILILOADER_PROFILE` and a separate `--user-data-dir`. Verify staged changes across cold starts.

## Regression Tests

- Name the concrete failure a user or plugin author could observe. Extend an existing case for the same behavior. Keep independently failing scenarios separate.
- Skip tests that only match source text, repeat a trivial forwarding call or verify a mock's own behavior.
- Put suites in `tests/*.test.cjs` and reuse `tests/helpers.cjs` for Electron and profile setup. The release script discovers suites automatically.
- Exercise the normal entry point. Mock external boundaries and trigger failures at the operation under test. For example, simulate a failed file replacement with valid JSON to test a failed save.
- Assert results such as persisted data, delivered events, access decisions and resource cleanup. Check exact wording, log counts or ordering only when the contract requires them.
- For a regression fix, verify that the test catches the original failure and passes with the fix. State which behavior still needs a real Electron client.

## Code Conventions

- Use CommonJS for main-process modules and ES modules for renderer files. Plugin preload scripts receive `ctx` directly.
- **Comments** are often in Chinese (项目面向中文用户)
- **No linter or formatter** configured — follow existing code style
- **Logging** via `init/clientLog.js` for the platform logger and `logger.js` for buffered startup messages.
- File naming: lowercase with underscores for directories, camelCase or lowercase for files

### UI Component Pattern

Controls in `renderer/components/` wrap native Vue components such as `VCheckbox`, `VDropdown` and `VTabs`. They extend `BaseComponent` and set the following fields.

- `_component` — Vue component constructor or object with `setup()` returning a render function
- `_props` — Vue component props
- `_slots` — Vue component slots
- `_wrapper_component` — Optional HTML wrapper element

`renderer/utils/vueRuntime.js` resolves the client's bundled Vue runtime. Its render polyfill shares the page app's components, directives and providers when available. Read reactive state inside the component render function. Use `BaseComponent._changeValue` for controls that need to roll back failed saves. See `Checkbox.js` and `Select.js`.

### bililoader-extension Plugin

Keep the extension's user-facing features under `plugins/bililoader-extension/src/`.

- **Main process** (`main.js`): Hooks like stealth mode, sleep time override
- **Renderer** (`renderer.js`): Settings UI, page-level features
- **Modules** (`modules/`): Self-contained feature implementations (feed-filter, stealth, bv2av)

## Configuration

- `init/paths.js` resolves the profile from `BILILOADER_PROFILE`, defaulting to `%APPDATA%\BiliLoader` on Windows and `~/.config/BiliLoader` on Linux and macOS.
- `init/config.js` merges `<profile>/config.json` with `init/defaults.json` and derives the default update channel from the loader version.
- Plugin settings live in `<profile>/data/<id>/config.json`. The manifest's `defaults` file supplies missing fields. Await `ctx.config.set` and `ctx.config.patch` to handle save errors. Every context uses `ctx.config.onChange((key, value) => …)` for per-field updates.

## Bilibili Client Internals

- **`biliApp`** global (main process) exposes services: `configService`, `storeService`, `reportService`, `windowService`, `windowFactory`, `playerService`, `notifyService`, `systemService`, `downloadService`, etc.
- The extension reads `fall-asleep-time` in `onBiliAppReady` and sets `app.configService.customConfig.fallAsleepTime` in milliseconds. The default is 900000 (15 minutes). A setting of 0 maps to -1 to disable sleep.
- When blocking automatic updates, preserve manual checks and the client's `autoUpdateInfoReady$` signal in `hooks/biliApp.js`. Sleep depends on the initial update check completing.
- **`biliBridgePc`** (renderer) provides `callNative`/`callNativeSync` for native calls
- Navigation: use Vue Router `$router.push()`, never `navigation.navigate()`
- Settings page URL: `index.html#/page/settings`
- Home page URL: `index.html#/page/home/recommends`

## Important Notes

- This is an early-stage personal project; APIs may change
- On Windows, `hooks/clientUpdate.js` schedules reinjection after an in-app update. Rerun setup after a standalone reinstall or an update to the original macOS app.
- Plugin IPC channels use `BiliLoader.plugin.<id>`.
