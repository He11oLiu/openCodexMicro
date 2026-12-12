import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  symlinkSync, writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ensureCodexShortcuts } from "../scripts/keybindings.mjs";
import { installPythonRuntime } from "../scripts/python-runtime.mjs";

function tempHome(t) {
  const home = mkdtempSync(join(tmpdir(), "openCodexMicro test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test("setup adds missing local shortcuts once and avoids the Page comment binding", async (t) => {
  const path = join(tempHome(t), ".codex", "keybindings.json");
  await ensureCodexShortcuts(path);
  await ensureCodexShortcuts(path);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), [
    { command: "composer.toggleFastMode", key: "Command+Alt+T" },
    { command: "forkThread", key: "Command+Alt+F" },
    { command: "realtimeVoice.toggleMicrophoneMute", key: "Command+Alt+Shift+M" }
  ]);
});

test("setup preserves disabled, customized, conflicting and malformed shortcuts", async (t) => {
  const path = join(tempHome(t), "keybindings.json");
  const overrides = JSON.stringify([
    { command: "composer.toggleFastMode", key: null },
    { command: "forkThread", key: "Command+Shift+G", version: 1 },
    { command: "other", key: "Shift + Option + CmdOrCtrl + m" }
  ]);
  for (const input of [overrides, "{", "{}", "[null]", "[{}]"]) {
    writeFileSync(path, input);
    await ensureCodexShortcuts(path);
    assert.equal(readFileSync(path, "utf8"), input);
  }
});

test("setup warns about a legacy Mic shortcut without changing it", async (t) => {
  const path = join(tempHome(t), "keybindings.json");
  const mic = { command: "realtimeVoice.toggleMicrophoneMute", key: "Cmd+Option+M" };
  writeFileSync(path, JSON.stringify([mic]));
  const warn = t.mock.method(console, "warn", () => {});
  await ensureCodexShortcuts(path);
  assert.match(warn.mock.calls[0].arguments[0], /page.addComment/);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).filter(
    (entry) => entry.command === mic.command
  ), [mic]);
});

function runtimeFixture(t) {
  const root = tempHome(t);
  const venv = join(root, "venv");
  const executable = join(venv, "bin", "python");
  mkdirSync(join(venv, "bin"), { recursive: true });
  symlinkSync("python3.14", executable);
  writeFileSync(join(venv, "marker"), "existing");
  const calls = [];
  const options = {
    python: "/usr/local/bin/python3", venv, requirements: "requirements.txt",
    run(command, args) {
      calls.push([command, ...args]);
      if (command === options.python) {
        mkdirSync(join(venv, "bin"), { recursive: true });
        writeFileSync(executable, "new");
      } else if (!existsSync(command)) {
        throw new Error("missing Python");
      }
    }
  };
  return { root, executable, calls, options };
}

test("setup replaces a broken venv, retains its files and reuses a working one", (t) => {
  const { root, executable, calls, options } = runtimeFixture(t);
  assert.equal(installPythonRuntime(options), executable);
  assert.deepEqual(calls[1], [options.python, "-m", "venv", options.venv]);
  assert.deepEqual(calls[2].slice(0, 4), [executable, "-m", "pip", "install"]);
  const backup = readdirSync(root).find((name) => name.endsWith(".bak"));
  assert.equal(readFileSync(join(root, backup, "marker"), "utf8"), "existing");
  calls.length = 0;
  installPythonRuntime(options);
  assert.ok(calls.every(([command]) => command === executable));
});

test("failed dependency installation restores the original broken environment", (t) => {
  const { options } = runtimeFixture(t);
  assert.throws(() => installPythonRuntime({
    ...options,
    run(command, args) {
      if (args.includes("pip")) throw new Error("pip failed");
      options.run(command, args);
    }
  }), /pip failed/);
  assert.equal(readFileSync(join(options.venv, "marker"), "utf8"), "existing");
});

// Only the JXA JSON parser runs unmodified. No desktop app is started or quit.
const macOnly = { skip: process.platform !== "darwin" };

function launch(t, pid, app, targets) {
  const home = tempHome(t);
  mkdirSync(join(home, "Library", "Logs"), { recursive: true });
  writeFileSync(join(home, app), '#!/bin/zsh\nprint -l -- "$@" > "$HOME/args"\n/bin/sleep 1', {
    mode: 0o755
  });
  const stubs = `
    test_osascript() {
      if [[ "$1" == "-l" && "$#" == 2 ]]; then
        print -l -- "${pid}" "$HOME/${app}"
      elif [[ "$1" == "-l" && "$4" == *NSFileHandle* ]]; then
        /usr/bin/osascript "$@"
      else
        print -r -- "$@" > "$HOME/alert"
      fi
    }
    test_open() { print -r -- "$@" > "$HOME/opened" }
    test_curl() {
      [[ "$*" == *"/json/list" && -n "$TEST_TARGETS" ]] || return 1
      [[ "${pid}" != 0 || -f "$HOME/args" ]] || return 1
      print -r -- "$TEST_TARGETS"
    }
  `;
  const source = readFileSync(new URL("../scripts/bridge-launcher.zsh", import.meta.url), "utf8")
    .replaceAll(/\/usr\/bin\/(osascript|open|curl)/g, "test_$1");
  const result = spawnSync("/bin/zsh", ["-f", "-c", stubs + source], {
    env: { HOME: home, TEST_TARGETS: targets ? JSON.stringify(targets) : "" },
    encoding: "utf8",
    timeout: 4000
  });
  assert.ifError(result.error);
  assert.equal(result.stderr, "");
  return { home, status: result.status };
}

const page = {
  type: "page",
  url: "app://-/index.html?main",
  webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/1"
};

test("Bridge starts either desktop executable and waits for the spawned PID", macOnly, (t) => {
  for (const [app, url] of [["Codex", "app://codex/index.html"], ["ChatGPT", page.url]]) {
    const { home, status } = launch(t, 0, app, [{ ...page, url }]);
    assert.equal(status, 0);
    assert.deepEqual(readFileSync(join(home, "args"), "utf8").trim().split("\n"), [
      "--remote-debugging-address=127.0.0.1",
      "--remote-debugging-port=9222",
      "--remote-allow-origins=http://127.0.0.1:9222"
    ]);
  }
});

test("Bridge ignores unrelated browsers, overlays and invalid sockets", macOnly, (t) => {
  const unrelated = [
    { ...page, url: "https://example.com" },
    { ...page, url: "app://-/index.html?avatar-overlay" },
    { ...page, url: "app://-/index.html?composition-surface" },
    { ...page, type: "worker" },
    { ...page, webSocketDebuggerUrl: "ws://example.com:9222/devtools/page/2" }
  ];
  for (const targets of [null, unrelated]) {
    const { home, status } = launch(t, 123, "ChatGPT", targets);
    assert.equal(status, 1);
    assert.equal(existsSync(join(home, "args")), false);
    assert.match(readFileSync(join(home, "alert"), "utf8"), /already running/);
  }
  const { home, status } = launch(t, 123, "ChatGPT", [...unrelated, page]);
  assert.equal(status, 0);
  assert.equal(existsSync(join(home, "args")), false);
  assert.match(readFileSync(join(home, "opened"), "utf8"), /com\.openai\.codex/);
});
