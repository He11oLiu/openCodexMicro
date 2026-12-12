# Configuration

openCodexMicro uses Codex Desktop's configuration for software shortcuts and
keeps device-specific visuals in a separate theme file.

## Action mapping

| D200 key | Function | Current Bridge builds | Local-only mode |
| --- | --- | --- | --- |
| 1–5 | Tasks | Open the task shown in that Micro slot | Open a local thread link |
| 6 | Fast | Toggle Fast | Shortcut |
| 7 | Usage / Focus | Focus Codex | Focus Codex |
| 8 | Pin | Pin or unpin the active task | Shortcut |
| 9 | New | Open a new task | Shortcut |
| 10 | Fork | Fork the active thread | Shortcut |
| 11 | Steer | Steer the current turn | Unavailable |
| 12 | Mic | Hold for dictation, release to stop | Toggle voice mute |
| 13 | Submit | Submit the composer draft | Shortcut or Enter behavior |
| 14 | Clock / Focus | Focus Codex | Focus Codex |

Changing a shortcut affects the local-only action. The D200 icon stays the same.

## Codex shortcut overrides

Codex Desktop stores shortcut overrides in:

```text
~/.codex/keybindings.json
```

Setup adds missing bindings for Fast, Fork, and Mic. It skips commands that
already have entries, including `"key": null`, and skips combinations already
assigned to another command. To leave this file untouched, run
`npm run setup -- --no-shortcuts`.

Older installations may use `Command+Alt+M` for Mic. Current Codex builds
assign that combination to `page.addComment`. If you see a conflict, edit
the existing Mic entry to use an available combination. Setup preserves
the old entry.

| Action | Codex command | Local-only shortcut |
| --- | --- | --- |
| Fast | `composer.toggleFastMode` | Setup adds `Command+Alt+T` |
| Fork | `forkThread` | Setup adds `Command+Alt+F` |
| Mic | `realtimeVoice.toggleMicrophoneMute` | Setup adds `Command+Alt+Shift+M` |
| Pin | `toggleThreadPin` | Defaults to `Command+Alt+P` |
| New | `newTask` | Defaults to `Command+N` |
| Submit | `composer.submit` | Defaults to the Desktop Enter behavior |

For example, merge the following entry into the existing array to set the
Mic shortcut. Replace the old Mic entry if it already exists.

```json
[
  {
    "command": "realtimeVoice.toggleMicrophoneMute",
    "key": "Command+Alt+Shift+M"
  }
]
```

The AppleScript translator supports these shortcuts.

- Use `Command`, `Cmd`, `CmdOrCtrl`, `Alt`, `Option`, `Ctrl`, `Control`, or `Shift` as modifiers.
- Use a single character, `Enter`, or `Return` as the main key.
- Examples include `Command+Alt+T`, `Command+Shift+N`, and `Command+Enter`.

Arrow keys, function keys, multi-character main keys, and unknown modifiers
are rejected. Fast, Fork, and Mic require a valid binding. Pin, New, and
Submit can use the defaults above. Explicitly disabled commands and
conflicting shortcuts are skipped.

The driver reads the file on each local shortcut press. Test the shortcut
in Codex Desktop before testing the physical key.

## Bridge actions, Submit, and Steer

Desktop build 26.1209.32027 exposes six Micro task slots. The D200 shows the first
five, keeps empty positions, and follows the configured task source. A task
press sends the displayed thread ID through `navigate-to-route` with
`threadSelection`, so Codex can resolve the project and host.

On current builds, Fast, Fork, Pin, New, Submit, and Steer each invoke a
desktop command once on key down. Mic starts composer dictation on key down
and stops it on release. Older renderers retain their Micro event and
control paths.

Bridge actions deliberately do not fall back to AppleScript after a failed or
timed-out HTTP response. The action may already have executed before the
response was lost, and replaying New, Fork, Submit, or a toggle would duplicate
or reverse the user's command. Configured shortcuts are used only after the
state adapter has switched to local-only mode.

In local-only mode, Submit follows the Desktop section of this file.

```text
~/.codex/config.toml
```

```toml
[desktop]
followUpQueueMode = "queue"
composerEnterBehavior = "enter"
```

Snake-case names are also accepted:

```toml
[desktop]
follow_up_queue_mode = "queue"
composer_enter_behavior = "enter"
```

Supported `composerEnterBehavior` values are `enter`, `cmdIfMultiline`, and
`cmdAlways`.

`composer.submit` in `keybindings.json` takes priority for Submit. Without an
override, Submit uses `Enter` when `composerEnterBehavior` is `enter`, and
`Command+Enter` otherwise.

Steer invokes the `composer.steer` command on current Bridge builds. It
requires a running task with Steer available. It has no shortcut fallback
because Enter can submit or queue the draft.

## Physical key layout

Physical positions use zero-based D200 indices in `standalone/d200.py`:

```python
ACTION_KEYS = {
    5: "fast",
    7: "pin",
    8: "new",
    9: "fork",
    10: "steer",
    11: "mic",
    12: "submit",
}
USAGE_DISPLAY_KEY = 6
FOCUS_KEY = 13
```

After moving existing actions, run the checks and reinstall:

```bash
npm run check
npm run setup
```

Adding a new action also requires updates to:

- `dispatch_desktop_action()` in `standalone/native_codex.py`;
- `surfaces` in `standalone/icon-theme.default.json`;
- the corresponding tests.

## Theme

The packaged theme is defined by:

```text
standalone/icon-theme.default.json
```

Runtime-ready 196×196 PNG files are in
`standalone/assets/generated/runtime/`. Full-resolution generation sources and
unused candidates are local authoring inputs and are excluded from the public
release snapshot.

After installation, place overrides in:

```text
~/Library/Application Support/openCodexMicro/icon-theme.json
```

Example:

```json
{
  "overridesOnly": true,
  "surfaces": {
    "fast": "/Users/your-name/Pictures/d200-fast.png"
  },
  "tasks": {
    "thinking": "/Users/your-name/Pictures/d200-thinking.png"
  },
  "usage": {
    "high": "#24c487",
    "medium": "#efa13b",
    "low": "#eb5d6c",
    "track": "#d2d7d6",
    "text": "#303638",
    "strokeWidth": 10,
    "fontSize": 36,
    "percentFontSize": 18
  }
}
```

Supported overrides:

- `tasks`: `idle`, `thinking`, `complete`, `input`, and `error`;
- `surfaces`: `fast`, `usage`, `pin`, `new`, `fork`, `steer`, `mic`, and
  `submit`;
- `usage`: ring, track, and text colors, stroke width, and font sizes.

Relative image paths are resolved from the directory containing
`icon-theme.json`. Task images are quantized to 128 colors and action images
to 96 colors.

The installer preserves every valid JSON theme, including themes created by
older releases. Invalid themes are backed up before a clean template is
created.

Restart the driver after editing the theme. A new HID session uploads a
complete current profile.

```bash
launchctl kickstart -k "gui/$(id -u)/io.opencodexmicro.d200"
```
