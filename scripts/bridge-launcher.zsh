#!/bin/zsh
set -u
unsetopt BG_NICE

bridge_log="$HOME/Library/Logs/openCodexMicro-codex-bridge.log"

# The bundle ID survives renames (Codex.app, ChatGPT.app). A process name
# also matches unrelated apps and can change during startup.
codex_info=$(/usr/bin/osascript -l JavaScript <<'JXA'
ObjC.import("AppKit")
const id = "com.openai.codex"
const running = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(id).firstObject
const url = running.isNil() ? $.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier(id) : running.bundleURL
if (!url.isNil()) {
  [running.isNil() ? 0 : running.processIdentifier, $.NSBundle.bundleWithURL(url).executablePath.js].join("\n")
}
JXA
)
codex_pid=${codex_info%%$'\n'*}
codex_binary=${codex_info#*$'\n'}
if [[ "$codex_pid" != <-> || ! -x "$codex_binary" ]]; then
  /usr/bin/osascript -e 'display alert "Codex Bridge" message "Could not locate the installed Codex desktop app (com.openai.codex)." as critical'
  exit 1
fi

bridge_ready() {
  local targets ready
  targets=$(/usr/bin/curl --noproxy '*' --silent --fail --max-time 0.2 \
    http://127.0.0.1:9222/json/list) || return 1
  # Another browser can also listen on 9222. Match the sidecar's main page
  # and loopback socket before reporting that Codex is available.
  ready=$(/usr/bin/osascript -l JavaScript -e '
    ObjC.import("Foundation")
    const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
    const targets = JSON.parse($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js)
    targets.some((page) => page && page.type === "page" &&
      /^app:\/\/(?:-|codex)\/index\.html(?:[?#]|$)/.test(page.url) &&
      !/avatar-overlay|composition-surface/i.test(page.url) &&
      /^ws:\/\/127\.0\.0\.1:9222\//.test(page.webSocketDebuggerUrl))
  ' <<<"$targets" 2>/dev/null)
  [[ "$ready" == true ]]
}

if (( codex_pid > 0 )); then
  if bridge_ready; then
    /usr/bin/open -b com.openai.codex
    exit 0
  fi
  /usr/bin/osascript -e 'display alert "Codex Bridge" message "Codex is already running. Task keys will use local fallback. To enable Bridge, quit Codex and open Codex Bridge again."'
  exit 1
fi

/usr/bin/nohup "$codex_binary" \
  --remote-debugging-address=127.0.0.1 \
  --remote-debugging-port=9222 \
  --remote-allow-origins=http://127.0.0.1:9222 \
  >>"$bridge_log" 2>&1 &
codex_pid=$!

for attempt in {1..300}; do
  if bridge_ready; then
    exit 0
  fi
  if ! kill -0 "$codex_pid" 2>/dev/null; then
    /usr/bin/osascript -e 'display alert "Codex Bridge" message "Codex exited before the bridge endpoint was ready. Check ~/Library/Logs/openCodexMicro-codex-bridge.log." as critical'
    exit 1
  fi
  /bin/sleep 0.1
done

/usr/bin/osascript -e 'display alert "Codex Bridge" message "Codex started, but the bridge endpoint is unavailable. Task keys will use local fallback."'
exit 1
