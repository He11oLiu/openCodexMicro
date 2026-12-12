// These functions are serialized into the renderer. Keep them self-contained.
// December builds export a Rspack runtime from an entry script and use signals
// instead of the named Micro assets and Jotai store used by older builds.
export async function discoverSignalBridge(runtime) {
  if (!runtime?.m || !runtime.c) throw new Error("Codex renderer runtime was not found");

  // Search factory metadata, never execute unrelated modules. Only the Micro
  // lighting model may need to load lazily when the settings page is closed.
  const findModule = (...markers) => {
    for (const id in runtime.m) {
      const factory = runtime.m[id];
      if (typeof factory !== "function") continue;
      const source = String(factory);
      if (markers.every((marker) => source.includes(marker))) return { id, source };
    }
    return null;
  };
  const lighting = () => findModule(".agentSource", ".lightingAutoOff", "selectedThreadKey");
  let model = lighting();
  if (!model) {
    const loader = findModule(".CodexMicroBridge")?.source;
    const chunk = loader?.match(/\.e\((\d+)\)\.then\([^;]{1,80}?\)\)\.CodexMicroBridge\b/);
    if (!chunk || typeof runtime.e !== "function") {
      throw new Error("Codex Micro signal module was not found");
    }
    await runtime.e(Number(chunk[1]));
    model = lighting();
  }
  if (!model) throw new Error("Codex Micro lighting model was not found");
  const resolvers = Object.values(runtime(model.id)).filter((value) =>
    value?.scope?.id && typeof value.resolve === "function"
  );

  const exported = (match) => Object.values(runtime.c[match?.id]?.exports ?? {});
  const bus = exported(findModule("dispatchHostMessage(", "hostMessageInterceptors", "bufferedMessages"))
    .find((value) => value?.handlers && typeof value.dispatchHostMessage === "function");
  const commands = exported(findModule("windows.show_home", "toggle-thread-pin", "keyboard_shortcut"));
  // Match the wrapper which forwards (command, undefined, source, context).
  // Other exports register handlers or only check whether a command is active.
  const dispatch = commands.find((fn) => typeof fn === "function" &&
    /return [\w$]+\([\w$]+,void 0,[\w$]+,[\w$]+\)/.test(String(fn)));

  // The composer and dictation service subscribe to separate press/release
  // signals. Derive their export names from the Micro component, not a chunk ID.
  const component = findModule(".subscribeInput(", "codex_micro_hid")?.source;
  const pair = component?.match(/"start"===[\w$]+\?([\w$]+)\.([\w$]+)\.emit\(\):\1\.([\w$]+)\.emit\(\)/);
  let mic;
  if (pair) {
    const binding = new RegExp('(?:var |let |const |,)' + pair[1].replaceAll('$', '\\$') +
      '=[\\w$]+\\("([\\w$]+)"\\)');
    const id = component.match(binding)?.[1];
    if (id) {
      // The composer can mount after the first snapshot.
      mic = {
        get down() { return runtime.c[id]?.exports?.[pair[2]]; },
        get up() { return runtime.c[id]?.exports?.[pair[3]]; }
      };
    }
  }
  return { resolvers, bus, dispatch, mic };
}

export async function loadSignalBridge(scripts, importNamespace, discover) {
  for (const script of [...scripts].reverse()) {
    if (script.type !== "module" || !/^app:\/\/[^/]+\/assets\/\d+\.[\w-]+\.js$/.test(script.src)) continue;
    const runtime = (await importNamespace(script.src)).__webpack_require__;
    if (runtime?.c && runtime.m) return discover(runtime);
  }
  throw new Error("Codex Micro slot signals are not loaded");
}

export function dispatchSignalAction(bridge, action, pressed, threadId) {
  if (action === "mic") {
    // A rescan can replace the model or composer during a hold. Always pair
    // release with the service that received the press in this document.
    const key = Symbol.for("codex-keyboard-dictation-release");
    const release = globalThis[key];
    if (!pressed) {
      delete globalThis[key];
      release?.emit();
      return true;
    }
    if (release) return true;
    const mic = bridge?.mic;
    if (typeof mic?.down?.emit !== "function" || typeof mic?.up?.emit !== "function") {
      throw new Error("Codex dictation is not available");
    }
    globalThis[key] = mic.up;
    mic.down.emit();
    return true;
  }
  if (!bridge) throw new Error("Codex renderer has reloaded");
  const { bus, dispatch } = bridge;
  if (!pressed) return true;
  if (action === "thread") {
    if (!threadId || !bus?.handlers?.["navigate-to-route"]?.size) {
      throw new Error("Codex thread navigation is not ready");
    }
    // threadSelection makes Codex resolve the saved project/host just as it
    // does for a Micro key. Never navigate by the current numeric slot.
    bus.dispatchHostMessage({
      type: "navigate-to-route",
      path: "/local/" + encodeURIComponent(threadId),
      threadSelection: { kind: "local", conversationId: threadId }
    });
    return true;
  }
  const command = {
    fast: "composer.toggleFastMode",
    approve: "approval.approve",
    reject: "approval.decline",
    fork: "forkThread",
    submit: "composer.submit",
    steer: "composer.steer",
    pin: "toggleThreadPin",
    new: "newTask"
  }[action];
  if (typeof command !== "string" || !dispatch?.(command, "codex_micro_hid")) {
    throw new Error("Codex " + action + " action is not available");
  }
  return true;
}
