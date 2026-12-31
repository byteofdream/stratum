# STRATUM

**STRATUM** is a next-generation Windows and Linux desktop development environment built with [Tauri 2](https://tauri.app/), Rust, and modular vanilla JavaScript.

The project uses Tauri's system webview for the interface, Rust for native operations, and locally packaged libraries for the editor, terminal, and UI. The primary stack is:

- **Tauri 2** — native application shell;
- **Rust 2021** — filesystem, search, Git, terminals, storage, and application management;
- **Vanilla JavaScript (ES modules)** — interface and client-side logic without a frontend framework;
- **Monaco Editor** — code editor;
- **xterm.js** — integrated terminal;
- **portable-pty** — system shell process management;
- **SQLite/Rusqlite** — local application and user data;
- **Material Symbols, Roboto, and JetBrains Mono** — locally packaged interface resources.

Current project version: **0.4.0**.

## Features

- Native Tauri window with saved size, position, and maximized state.
- **Dark**, **Light**, and **Midnight** themes with persisted settings.
- Folder-based workspaces, recent projects and files, restored tabs, and layout state.
- File explorer with create, rename, move to trash, copy, and move operations.
- Monaco Editor with tabs, file saving, diagnostics, syntax highlighting, and HTML preview.
- Workspace-wide text search and in-file replacement.
- Read-only Git status.
- Integrated terminals backed by the system shell and portable-pty.
- Command palette, keyboard shortcuts, status bar, and Output panel.
- Local configuration and application state without a required cloud service.

### Current limitations

- Git staging and commit workflows are not implemented.
- A complete third-party extension runtime is not implemented.
- Full Language Server Protocol integration is not available.
- The project primarily targets Windows and Linux; macOS is not a declared target of the current configuration.

## Project structure

```text
STRATUM/
├── src/                         # Application frontend
│   ├── assets/                  # Images and static resources
│   ├── scripts/                 # Interface ES modules
│   │   ├── core/                # State, events, storage, Tauri bridge
│   │   ├── editor/              # Editor, tabs, models, and actions
│   │   ├── explorer/            # File explorer and file operations
│   │   ├── features/            # Git and Extensions views
│   │   ├── panels/              # Sidebar, status bar, and Output
│   │   ├── terminal/            # xterm.js integration
│   │   ├── ui/                  # Shared interface components
│   │   └── workspace/           # Workspace and settings management
│   ├── styles/                  # Layout, component, and theme CSS
│   ├── vendor/                  # Local vendor resources
│   └── index.html               # Frontend entry point
├── src-tauri/                   # Tauri/Rust native shell
│   ├── src/                     # Rust backend modules
│   ├── capabilities/            # Tauri capabilities
│   ├── icons/                   # Application icons
│   ├── build.rs                 # Tauri build script
│   ├── Cargo.toml               # Rust dependencies
│   └── tauri.conf.json          # Tauri and build configuration
├── scripts/                     # Validation and vendor asset scripts
├── package.json                 # npm scripts and frontend dependencies
├── package-lock.json            # Locked npm dependencies
└── LICENSE                      # MIT license
```

Main Rust modules:

| Module | Purpose |
| --- | --- |
| `commands.rs` | Tauri commands invoked by the frontend |
| `filesystem.rs` | File and directory operations |
| `workspace.rs` | Workspace creation and management |
| `storage.rs` | Local application and configuration storage |
| `search.rs` | Workspace search and replacement |
| `git.rs` | Git status retrieval |
| `terminal.rs` | Terminal process creation and management |
| `window_state.rs` | Window state persistence and restoration |

## Requirements

Development requires:

- [Node.js](https://nodejs.org/) with npm;
- [Rust](https://rust-lang.org/) **1.77 or later**;
- the Tauri system libraries and build tools required by your OS;
- Git;
- on Windows, a supported C++/WebView2 development environment according to the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

Verify the toolchain before starting:

```powershell
node --version
npm --version
rustc --version
cargo --version
git --version
```

## Installation and launch

Clone the repository and enter the project root:

```powershell
git clone <repository-url>
cd STRATUM
```

Install npm dependencies. The `postinstall` script automatically prepares local vendor resources:

```powershell
npm install
```

Launch the application in development mode:

```powershell
npm run dev
```

This command starts Tauri in development mode, prepares the frontend resources, and opens the STRATUM desktop window.

## JavaScript validation

Check the syntax of first-party JavaScript modules:

```powershell
npm run check:js
```

Check Rust code separately:

```powershell
cd src-tauri
cargo check
```

## Build

Build a debug desktop binary without an installer bundle:

```powershell
npm run build:debug
```

Build the application and bundles for the current platform:

```powershell
npm run build
```

Generated artifacts are typically located in:

```text
src-tauri/target/release/bundle/
```

Cargo debug and intermediate artifacts are located in `src-tauri/target/`.

## npm scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Tauri in development mode |
| `npm run build` | Build the application and bundles for production |
| `npm run build:debug` | Build a debug binary without an installer bundle |
| `npm run check:js` | Check JavaScript syntax |
| `npm run vendor` | Prepare local vendor resources |
| `npm run tauri -- <command>` | Invoke the Tauri CLI directly |

## Configuration

The main application configuration is located in `src-tauri/tauri.conf.json`. Frontend state and settings are persisted locally through backend storage. Tauri configuration and permissions are defined in:

- `src-tauri/tauri.conf.json`;
- `src-tauri/capabilities/default.json`;
- `src-tauri/src/storage.rs`;
- `src-tauri/src/window_state.rs`.

Vendor resources are generated from npm packages by `scripts/vendor-assets.mjs`. After changing frontend dependencies, run `npm install` or `npm run vendor`.

## Development

1. Create a branch from the current working branch.
2. Make changes in the corresponding frontend or Rust module.
3. Run `npm run check:js`.
4. For backend changes, run `cargo check` in `src-tauri/`.
5. Verify the application with `npm run dev`.
6. For changed user-facing workflows, verify the build with `npm run build:debug`.

## License

This project is distributed under the **MIT License**. The full text is available in [LICENSE](LICENSE).
