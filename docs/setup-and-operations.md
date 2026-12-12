# Setup and Operations

openCodexMicro picks a source automatically.

| How Codex was launched | State and task-key navigation |
| --- | --- |
| `Codex Bridge.app` | Codex Micro task slots and desktop navigation with project and host selection |
| Normal desktop launch | Local app-server and rollout state with `codex://threads/<id>` links |

Bridge shows the first five of six Micro slots. It follows the configured
task source, including local and Codex-managed SSH tasks, and preserves empty
slots. The default source is Most Recent.

If Bridge is unavailable at startup, the driver starts local-only mode
immediately. If an active connection drops, the driver keeps its last good
display for five seconds before switching. It returns to Bridge when the
connection recovers. Local-only mode does not open SSH sessions or read
remote databases.

## Dependencies

- macOS with Codex Desktop
- Ulanzi D200 over USB
- Node.js 20 or newer
- Python 3.11 or newer with `venv`
- Accessibility permission for local-only action shortcuts

The installer creates an isolated runtime venv and installs:

| Dependency | Purpose |
| --- | --- |
| `hidapi` | Read D200 keys and send HID profiles |
| Pillow | Render and quantize key images |

The runtime venv is stored at:

```text
~/Library/Application Support/openCodexMicro/venv/
```

## Install

```bash
npm install
npm run setup
```

The installer validates Python before changing active services, builds the
bridge, creates the private runtime directory, and starts the D200 and bridge
sidecar LaunchAgents. It also installs and ad-hoc signs:

```text
~/Applications/Codex Bridge.app
```

The Bridge LaunchAgent prefers the stable Homebrew Node symlinks at
`/opt/homebrew/bin/node` and `/usr/local/bin/node`, so a Cellar version upgrade
does not strand the service on a removed executable. Candidates older than the
documented Node requirement are skipped. Set `CODEX_KEYBOARD_NODE` while
running the installer to select another compatible executable explicitly.

If a Python upgrade broke the installed virtual environment, rerun setup.
It saves the old directory as `venv.invalid-<timestamp>.bak`, rebuilds the
environment, and checks that `hid` and `PIL.Image` import successfully.
If rebuilding fails, setup restores the previous directory.

By default, setup adds missing Fast, Fork, and Mic
[shortcut bindings](configuration.md#codex-shortcut-overrides) if the
combinations are free. Existing overrides and explicit unbindings are
preserved. Use either option separately or combine them.

| Option | Effect |
| --- | --- |
| `--no-shortcuts` | Leave `~/.codex/keybindings.json` untouched |
| `--no-start` | Install the files, unload previous managed jobs, and leave both LaunchAgents stopped |

```bash
npm run setup -- --no-shortcuts --no-start
```

### Migration from CodexKeyboard

The installer stops and removes old native and bridge LaunchAgents. An old
`icon-theme.json` is migrated to openCodexMicro and retained as
`icon-theme.legacy-backup.json` before the obsolete runtime is removed.

## Starting Codex

1. Quit the current Codex desktop app.
2. Double-click `~/Applications/Codex Bridge.app`.
3. Run `curl --noproxy '*' http://127.0.0.1:17373/health`. A connected renderer reports
   `codexConnected` as `true`.

The wrapper locates the app by its bundle ID, `com.openai.codex`, so it
works with both ChatGPT.app and Codex.app. If the app is already open,
the wrapper leaves it running. It focuses an existing Bridge session or
prompts you to quit and reopen through Bridge.

On a fresh start, the wrapper launches the desktop executable with these
arguments.

```text
--remote-debugging-address=127.0.0.1
--remote-debugging-port=9222
--remote-allow-origins=http://127.0.0.1:9222
```

The wrapper checks `/json/list` for a Codex main window and its loopback
debugging socket. It allows at least 30 seconds for a cold start while the
process is alive. An unrelated browser on port 9222 cannot satisfy the
check. If the endpoint stays unavailable, the driver uses local-only mode.
CDP listens on `127.0.0.1:9222` and the sidecar on `127.0.0.1:17373`.

## macOS permissions

Open:

```text
System Settings → Privacy & Security → Accessibility
```

For local-only action shortcuts, allow the installed Python process to control
`System Events` and approve automation prompts if macOS asks. Bridge task
switching and Focus work without this permission. Dictation also needs
microphone access in the desktop app.

## Installed files and services

Runtime files, venv, theme, caches, and logs:

```text
~/Library/Application Support/openCodexMicro/
```

LaunchAgents:

```text
~/Library/LaunchAgents/io.opencodexmicro.d200.plist
~/Library/LaunchAgents/io.opencodexmicro.bridge.plist
```

Inspect or restart them:

```bash
launchctl print "gui/$(id -u)/io.opencodexmicro.d200"
launchctl print "gui/$(id -u)/io.opencodexmicro.bridge"
launchctl kickstart -k "gui/$(id -u)/io.opencodexmicro.d200"
launchctl kickstart -k "gui/$(id -u)/io.opencodexmicro.bridge"
```

Logs:

```bash
tail -f "$HOME/Library/Application Support/openCodexMicro/d200.log"
tail -f "$HOME/Library/Application Support/openCodexMicro/d200-error.log"
tail -f "$HOME/Library/Application Support/openCodexMicro/bridge.log"
tail -f "$HOME/Library/Application Support/openCodexMicro/bridge-error.log"
tail -f "$HOME/Library/Logs/openCodexMicro-codex-bridge.log"
```

The last file is written by `Codex Bridge.app` itself and records launcher
startup failures. It lives outside the runtime directory; the current
`npm run uninstall` command does not remove this launcher log.

## Diagnostics

From the repository:

```bash
# Validate rendering, profile ZIP generation, and HID framing.
python3 standalone/d200.py --self-test

# Read one Codex state snapshot without opening the D200.
python3 standalone/d200.py --state

# Explicit legacy local/SSH diagnostic (may open SSH monitors).
python3 standalone/d200.py --native-state

# Identify the HID interface without writing to it.
python3 standalone/d200.py --diagnose

# Bridge sidecar and current Codex connection.
curl --noproxy '*' http://127.0.0.1:17373/health
curl --noproxy '*' http://127.0.0.1:17373/state
```

If the current Python lacks runtime dependencies:

```bash
"$HOME/Library/Application Support/openCodexMicro/venv/bin/python" \
  standalone/d200.py --self-test
```

| Symptom | Check |
| --- | --- |
| D200 is missing or reconnecting | USB cable, port, `d200-error.log`, and `--diagnose` |
| D200 starts or reconnects but some keys stay stale | Confirm the log shows one `uploading full profile`; the current driver treats every new HID session as an unknown framebuffer |
| Codex Micro says `Not detected` | Current builds read renderer signals without emulating a connected Micro. Check `codexConnected` in `/health` and the six slots in `/state` |
| A service stopped after a Homebrew upgrade | Check both LaunchAgent executable paths with `launchctl print`. Rerun setup to repair missing runtime paths |
| Bridge task key does not switch | Check `bridge-error.log` and the sidecar health endpoint |
| Normal-mode local task does not switch | Check whether Codex handles `codex://threads/<id>` |
| Remote task is missing | Launch through `Codex Bridge.app` and check the Micro task source. Only the first five slots appear on the D200 |
| Steer does nothing | Launch through `Codex Bridge.app`, check bridge health, and confirm a running task exposes the composer Steer action |
| Mic does nothing or opens a page comment | Try dictation in the desktop composer. In local-only mode, check the [mute shortcut](configuration.md#codex-shortcut-overrides) for a conflict with `Command+Alt+M` |
| A Bridge action does nothing | Check `/health`, `bridge-error.log`, and whether the action is available in the current desktop view. The driver avoids replaying failed requests through AppleScript |
| Pin or New does nothing in local-only mode | Verify Accessibility and the configured shortcut directly in Codex |
| Theme changes do not appear | Restart the driver as described in [Configuration](configuration.md#theme) |
| Usage is temporarily empty | Wait for initial app-server data and check the Codex account connection |

## Update

```bash
npm install
npm run check
npm run setup
```

## Uninstall

```bash
npm run uninstall
```

This stops both openCodexMicro LaunchAgents, removes `Codex Bridge.app`, and
deletes current and recognized legacy runtime directories. Back up a custom
theme first. The separate launcher log at
`~/Library/Logs/openCodexMicro-codex-bridge.log` is retained.

## Development

```bash
python3.11 -m venv .venv
source .venv/bin/activate
python -m pip install -r standalone/requirements.txt
npm run check
```

Available commands:

```bash
npm test
npm run build:bridge
npm run check
```

Main entry points:

- `standalone/d200.py` handles HID input, profiles, and the display queue.
- `standalone/native_codex.py` manages Bridge and local state, navigation, and shortcuts.
- `src/bridge/` contains the renderer integration and the loopback sidecar.
- `scripts/build-bridge.mjs` bundles the sidecar.
- `scripts/bridge-launcher.zsh` launches Codex and checks the renderer endpoint.
- `scripts/install.mjs` installs or migrates the driver and packages the launcher.
- `scripts/uninstall.mjs` removes the services, launcher, and runtime.
