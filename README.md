# openCodexMicro

**Turn your Ulanzi D200 into Codex Micro — plus the controls that make it a
complete Codex Desktop companion.**

[中文说明](README_zh.md)

![Meet OpenCodexMicro](docs/images/opencodexmicro-promo-comic-v2.png)

openCodexMicro gives Codex Desktop a dedicated hardware surface. See what your
latest tasks are doing, jump between them with one press, and keep the actions
you use most under your fingertips.

![openCodexMicro on an Ulanzi D200](docs/images/codex-keyboard-hero.png)

## What it does

| Feature | Behavior |
| --- | --- |
| Five live task keys | Follow the Codex Micro task source, including local and Codex-managed SSH tasks, with idle, thinking, complete, input/approval, or error states |
| Instant task switching | Opens the exact task shown on the physical key |
| Codex controls | Fast, Pin, New, Fork, Steer, Mic, and Submit |
| Usage at a glance | Shows the current weekly allowance remaining, without predicting a future period |
| Clock and Focus | Keeps the D200 firmware clock and uses it as a Codex focus key |
| Renderer-native integration | Reads Codex's own task order, status, and selection and lets Codex route each task to its project and host |
| Responsive display | Sends only changed keys and keeps input ahead of display transfers |
| HID recovery | Treats every daemon start or USB reconnect as an unknown framebuffer and sends one complete current profile before committing a new key mapping |

![openCodexMicro flat key layout](docs/images/open-codex-micro-layout.png)

![openCodexMicro in a desktop workspace](docs/images/codex-keyboard-workspace.png)

This is an unofficial project for **macOS, Codex Desktop, and Ulanzi D200**.
The entire project was vibe-coded with Codex.

## Install

Requirements:

- macOS with Codex Desktop installed
- Ulanzi D200 connected over USB
- Node.js 20+
- Python 3.11+ with `venv`

Clone the repository, then run:

```bash
npm install
npm run setup
```

Setup installs the D200 driver, an isolated Python environment with `hidapi`
and Pillow, two user LaunchAgents, and `~/Applications/Codex Bridge.app`.
It migrates legacy CodexKeyboard installations and preserves custom themes.

Setup also adds missing Fast, Fork, and Mic shortcuts for local-only mode if
the keys are free. It preserves custom bindings and disabled commands. To
leave shortcuts untouched, use `npm run setup -- --no-shortcuts`. Add
`--no-start` to leave both services stopped.

## Connect to Codex

Quit the desktop app, then open **Codex Bridge.app**. The launcher finds
Codex by bundle ID, including installations named ChatGPT.app, and starts it
with a loopback-only debugging endpoint.

Bridge reads six Codex Micro task slots every 500 ms and shows the first five.
The keys follow the configured source (Most Recent by default) and preserve
empty slots. Pressing a key opens the exact conversation shown, including
temporary `client-new-thread:<uuid>` tasks. On desktop build 26.1209.32027,
the Micro settings page may show no hardware attached. Open
`http://127.0.0.1:17373/health` and check that `codexConnected` is `true`.

Fast, Fork, Pin, New, Submit, and Steer invoke Codex commands once per
press. Hold Mic to dictate and release it to stop. If a Bridge request times
out, the driver avoids sending the action twice.

Opening Codex normally gives you local tasks and shortcut controls. Mic
toggles voice mute in this mode. Steer requires Bridge because Enter can
submit or queue a draft. The driver starts local mode immediately if Bridge
is unavailable at startup and waits five seconds after losing an active
connection. Only the explicit `--native-state` diagnostic can start the
legacy SSH monitor.

See [Setup and operations](docs/setup-and-operations.md) for permissions,
logs, diagnostics, updates, migration, and uninstall instructions.

## Configure

Local-only mode follows Codex Desktop's own shortcuts. If Mic opens a page
comment after an upgrade, change its old `Command+Alt+M` binding to an
unused combination such as `Command+Alt+Shift+M`.

Shortcut overrides:

```text
~/.codex/keybindings.json
```

Submit behavior:

```text
~/.codex/config.toml
```

Theme overrides:

```text
~/Library/Application Support/openCodexMicro/icon-theme.json
```

Shortcut and Desktop settings are read when a key is pressed, so they normally
do not require a driver restart. Theme changes require a display refresh.

See [Configuration](docs/configuration.md) for supported commands, shortcut
syntax, Submit/Steer behavior, physical key remapping, and theme options.

See [CHANGELOG.md](CHANGELOG.md) for release notes.

The repository also includes reusable Codex skills:

| Skill | Purpose |
| --- | --- |
| [`install-open-codex-micro`](skills/install-open-codex-micro/SKILL.md) | Install or update, confirm shortcut changes, review permissions, and choose whether to start the daemon |
| [`customize-open-codex-micro-icons`](skills/customize-open-codex-micro-icons/SKILL.md) | Replace or generate task and action icons |
| [`remap-open-codex-micro-keys`](skills/remap-open-codex-micro-keys/SKILL.md) | Move existing controls or implement a new key action |

## Documentation

- [Configuration](docs/configuration.md)
- [Setup and operations](docs/setup-and-operations.md)
- [Architecture](docs/architecture.md)
- [D200 protocol notes](docs/d200-standalone.md)
- [Engineering constraints](docs/errors.md)

## License

Released under the [MIT License](LICENSE). See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party attributions.
