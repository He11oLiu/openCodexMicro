import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const fallbackKeys = [
  ["composer.toggleFastMode", "Command+Alt+T"],
  ["forkThread", "Command+Alt+F"],
  // Command+Alt+M is now the default for page.addComment.
  ["realtimeVoice.toggleMicrophoneMute", "Command+Alt+Shift+M"]
];

function macShortcut(key) {
  const aliases = {
    cmd: "command",
    cmdorctrl: "command",
    commandorcontrol: "command",
    option: "alt",
    ctrl: "control"
  };
  // Reserve the first stroke of a multi-stroke binding, too.
  return key.trim().toLowerCase().replace(/\s*\+\s*/g, "+").split(/\s+/)[0].split("+")
    .map((part) => aliases[part] ?? part).sort().join("+");
}

export async function ensureCodexShortcuts(path) {
  let entries = [];
  try {
    const existing = await readFile(path, "utf8");
    entries = existing.trim() ? JSON.parse(existing) : [];
    if (!Array.isArray(entries) || entries.some((entry) =>
      typeof entry?.command !== "string" ||
      (typeof entry.key !== "string" && entry.key !== null)
    )) {
      throw new SyntaxError("Expected an array of Codex shortcuts");
    }
  } catch (error) {
    if (error instanceof SyntaxError) {
      console.warn(`Skipping shortcut setup. Invalid keybindings preserved at ${path}`);
      return;
    }
    if (error.code !== "ENOENT") throw error;
  }

  const occupied = new Set(entries.filter(({ key }) => key).map(({ key }) => macShortcut(key)));
  const additions = [];
  for (const [command, key] of fallbackKeys) {
    // A null key explicitly unbinds a command.
    const existing = entries.findLast((entry) => entry.command === command);
    if (existing) {
      if (command === "realtimeVoice.toggleMicrophoneMute" &&
          macShortcut(existing.key ?? "") === macShortcut("Command+Alt+M")) {
        console.warn("Kept the existing Mic shortcut. Command+Alt+M may also trigger " +
          "page.addComment. See docs/configuration.md for a new binding.");
      }
      continue;
    }
    if (occupied.has(macShortcut(key))) {
      console.warn(`Skipping ${command}. ${key} is already in use.`);
      continue;
    }
    additions.push({ command, key });
  }
  if (!additions.length) return;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify([...entries, ...additions], null, 2) + "\n", {
    mode: 0o600
  });
  for (const { command, key } of additions) {
    console.log(`Added Codex shortcut ${command} → ${key}`);
  }
}
