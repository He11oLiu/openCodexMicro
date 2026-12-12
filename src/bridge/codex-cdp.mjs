import { execFile } from "node:child_process";
import { promisify } from "node:util";
import WebSocket from "ws";
import { localThreadKey, validateThreadId } from "./thread-key.mjs";
import { discoverSignalBridge, dispatchSignalAction, loadSignalBridge } from "./renderer.mjs";

const execFileAsync = promisify(execFile);
const USAGE_REFRESH_MS = Math.max(
  15000,
  Number(process.env.CODEX_KEYBOARD_USAGE_REFRESH_SECONDS || 600) * 1000
);
export const SLOT_SOURCE_REFRESH_MS = 2000;

export async function resolveMicroBus({
  cachedBus,
  urls,
  importNamespace
}) {
  const isBus = (candidate) => Boolean(
    candidate && typeof candidate === "object" &&
    candidate.handlers instanceof Map &&
    (typeof candidate.dispatchHostMessage === "function" ||
      typeof candidate.dispatchMessage === "function")
  );
  if (isBus(cachedBus)) return cachedBus;
  for (const url of [...new Set(urls)]
    .filter((candidate) => /vscode-api|codex-micro|app-initial/.test(candidate))
    .slice(0, 120)) {
    try {
      const namespace = await importNamespace(url);
      const bus = Object.values(namespace).find(isBus);
      if (bus) return bus;
    } catch {}
  }
  return null;
}

export function isSlotSourceFresh(
  source,
  root,
  now = Date.now(),
  refreshMs = 2000
) {
  return Boolean(
    source && source.root === root &&
    (source.signal ? !source.node?.graph?.disposed : source.node?.store) &&
    Number.isFinite(source.discoveredAt) &&
    now - source.discoveredAt >= 0 &&
    now - source.discoveredAt < refreshMs
  );
}

export function readCachedSlotSource(
  source,
  root,
  now = Date.now(),
  refreshMs = 2000
) {
  if (!isSlotSourceFresh(source, root, now, refreshMs)) return null;
  try {
    const slots = source.signal
      ? source.signal.get()
      : source.node.store.get(source.resolver.resolve(source.node, source.contextMap));
    if (!(
      Array.isArray(slots) && slots.length === 6 &&
      slots.every((slot, index) => slot?.id === index)
    )) return null;
    return slots;
  } catch {
    return null;
  }
}

export async function resolveSlotSnapshot({
  source,
  root,
  refreshMs = 2000,
  discover,
  invalidate = () => {},
  clock = Date.now
}) {
  const slots = readCachedSlotSource(source, root, clock(), refreshMs);
  if (slots) return { source, slots, cacheHit: true };
  if (source) invalidate(source);
  const discovered = await discover();
  if (!discovered?.source || !(
    Array.isArray(discovered.slots) && discovered.slots.length === 6 &&
    discovered.slots.every((slot, index) => slot?.id === index)
  )) {
    throw new Error("Codex Micro slot store was not found");
  }
  return {
    source: { ...discovered.source, discoveredAt: clock() },
    slots: discovered.slots,
    cacheHit: false
  };
}

export function findRateLimitPayload(value, depth = 0, seen = new Set()) {
  if (!value || typeof value !== "object" || depth > 4 || seen.has(value)) return null;
  seen.add(value);
  for (const key of ["rate_limit", "rateLimit", "rate_limits", "rateLimits"]) {
    const candidate = value[key];
    if (candidate && typeof candidate === "object") return candidate;
  }
  if (
    value.primary_window || value.secondary_window ||
    value.primaryWindow || value.secondaryWindow ||
    value.primary || value.secondary
  ) return value;
  for (const nested of Object.values(value)) {
    const found = findRateLimitPayload(nested, depth + 1, seen);
    if (found) return found;
  }
  return null;
}

export function normalizeUsageWindow(window, role) {
  if (!window || typeof window !== "object") return null;
  const rawUsedPercent = window.used_percent ?? window.usedPercent;
  if (
    !["number", "string"].includes(typeof rawUsedPercent) ||
    (typeof rawUsedPercent === "string" && !rawUsedPercent.trim())
  ) return null;
  const usedPercent = Number(rawUsedPercent);
  if (!Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100) {
    return null;
  }
  const seconds = Number(window.limit_window_seconds ?? window.limitWindowSeconds);
  const durationMinutes = Number(window.windowDurationMins ?? window.window_duration_mins);
  const minutes = Number.isFinite(seconds) && seconds > 0 ? seconds / 60
    : Number.isFinite(durationMinutes) && durationMinutes > 0 ? durationMinutes
      : null;
  const kind = minutes != null && Math.abs(minutes - 300) <= 1 ? "five-hour"
    : minutes != null && Math.abs(minutes - 10080) <= 1 ? "weekly"
      : "other";
  const used = Math.min(100, Math.max(0, usedPercent));
  return {
    id: kind === "other" ? role : kind,
    kind,
    usedPercent: used,
    remainingPercent: 100 - used,
    resetsAt: Number(window.reset_at ?? window.resetsAt) || null
  };
}

export function selectRateLimitUsage(queries, now = Date.now()) {
  const ranked = [...queries].sort((left, right) => {
    const score = (query) => {
      const key = String(JSON.stringify(query?.queryKey)).toLowerCase();
      if (key === '["rate-limit-status"]') return 0;
      return key.includes("rate") && key.includes("limit") ? 1 : 2;
    };
    return score(left) - score(right);
  });
  let refreshQuery = null;
  for (const query of ranked) {
    const key = String(JSON.stringify(query?.queryKey)).toLowerCase();
    if (!refreshQuery && key.includes("rate") && key.includes("limit")) {
      refreshQuery = query;
    }
    const rateLimit = findRateLimitPayload(query?.state?.data);
    if (!rateLimit) continue;
    const windows = [
      normalizeUsageWindow(
        rateLimit.primary_window ?? rateLimit.primaryWindow ?? rateLimit.primary,
        "primary"
      ),
      normalizeUsageWindow(
        rateLimit.secondary_window ?? rateLimit.secondaryWindow ?? rateLimit.secondary,
        "secondary"
      )
    ].filter((window) => window && window.kind !== "other");
    if (!windows.some((window) => window.kind === "weekly")) continue;
    return {
      query,
      refreshQuery: query,
      usage: {
        windows,
        observedAt: Number(query?.state?.dataUpdatedAt) || now
      }
    };
  }
  return { query: null, refreshQuery, usage: null };
}
const DEVICE_STATE = {
  type: "codex-micro-device-state-changed",
  state: { status: "connected", error: null, battery: { percentage: 100, isCharging: true } }
};
const MICRO_ACTION_KEYS = Object.freeze({
  fast: "ACT06",
  approve: "ACT07",
  reject: "ACT08",
  fork: "ACT09",
  mic: "ACT10",
  submit: "ACT12"
});
const RENDERER_ACTIONS = new Set(["pin", "new"]);

const RELEASE_DICTATION = `(${dispatchSignalAction.toString()})(null, "mic", false)`;
const ENABLE_EXPRESSION = `(async () => {
  // New builds expose the Micro data model even without an attached device.
  if ([...document.scripts].some((script) =>
    script.type === "module" && /\\/assets\\/\\d+\\.[\\w-]+\\.js$/.test(script.src)
  )) {
    // A previous sidecar connection may have ended during a hold.
    ${RELEASE_DICTATION};
    return { ready: true };
  }
  const gateName = "3207467860";
  const statsig = globalThis.__STATSIG__;
  const clients = [...new Set([statsig?.firstInstance, ...Object.values(statsig?.instances ?? {})].filter(Boolean))];
  for (const client of clients) {
    if (client.overrideAdapter?.__codexKeyboardGate !== gateName) {
      const original = client.overrideAdapter ?? {};
      client.overrideAdapter = new Proxy(original, {
        get(target, property) {
          if (property === "__codexKeyboardGate") return gateName;
          if (property === "getGateOverride") return (gate, user, options) => {
            if (gate?.name === gateName) return { ...gate, value: true };
            const fallback = Reflect.get(target, property, target);
            return typeof fallback === "function" ? fallback.call(target, gate, user, options) : gate;
          };
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        }
      });
    }
    client._memoCache = {};
    client.$emt?.({ name: "values_updated" });
  }
  const urls = [...new Set([
    ...[...document.querySelectorAll("link[href],script[src]")].map((el) => el.href || el.src),
    ...performance.getEntriesByType("resource").map((entry) => entry.name)
  ])].filter((url) => url.includes("/assets/") && url.endsWith(".js"));
  const resolveMicroBus = ${resolveMicroBus.toString()};
  const bus = await resolveMicroBus({
    cachedBus: globalThis[Symbol.for("codex-keyboard-micro-bus")],
    urls,
    importNamespace: (url) => import(url)
  });
  if (bus) {
    globalThis[Symbol.for("codex-keyboard-micro-bus")] = bus;
    const dispatch = bus.dispatchHostMessage ?? bus.dispatchMessage;
    dispatch.call(bus, ${JSON.stringify(DEVICE_STATE)});
    return { ready: true, clients: clients.length };
  }
  return { ready: clients.length > 0, clients: clients.length };
})()`;

const SNAPSHOT_EXPRESSION = `(async () => {
  const startedAt = performance.now();
  const root = document.getElementById("root");
  const reactKey = root && Object.getOwnPropertyNames(root).find((key) => key.startsWith("__reactContainer$"));
  if (!root || !reactKey) throw new Error("Codex React root was not found");
  const sourceKey = Symbol.for("codex-keyboard-micro-snapshot-source");
  const validSlots = (slots) =>
    Array.isArray(slots) && slots.length === 6 &&
    slots.every((slot, index) => slot?.id === index);
  const isSlotSourceFresh = ${isSlotSourceFresh.toString()};
  const readCachedSlotSource = ${readCachedSlotSource.toString()};
  const resolveSlotSnapshot = ${resolveSlotSnapshot.toString()};
  const resolveMicroBus = ${resolveMicroBus.toString()};
  const discoverSignalBridge = ${discoverSignalBridge.toString()};
  const loadSignalBridge = ${loadSignalBridge.toString()};
  const bridgeKey = Symbol.for("codex-keyboard-signal-bridge");
  const discoverSource = async () => {
    const urls = [...new Set([
      ...[...document.querySelectorAll("link[href],script[src]")].map((el) => el.href || el.src),
      ...performance.getEntriesByType("resource").map((entry) => entry.name)
    ])].filter((url) => url.includes("/assets/") && url.endsWith(".js"));
    const slotSignalsUrl = urls.find((url) => url.includes("/assets/codex-micro-slot-signals-"));
    let resolvers;
    if (!slotSignalsUrl) {
      const bridge = globalThis[bridgeKey] ??= await loadSignalBridge(
        document.scripts, (url) => import(url), discoverSignalBridge
      );
      if (!bridge.bus?.handlers?.["navigate-to-route"]?.size || !bridge.dispatch) {
        delete globalThis[bridgeKey];
        throw new Error("Waiting for Codex thread navigation and commands");
      }
      resolvers = bridge.resolvers;
    } else {
      const busKey = Symbol.for("codex-keyboard-micro-bus");
      const bus = await resolveMicroBus({
        cachedBus: globalThis[busKey],
        urls,
        importNamespace: (url) => import(url)
      });
      if (bus) {
        globalThis[busKey] = bus;
        if ((bus.handlers.get("codex-micro-hid-event")?.size ?? 0) === 0) {
          (bus.dispatchHostMessage ?? bus.dispatchMessage).call(bus, ${JSON.stringify(DEVICE_STATE)});
        }
      }
      const signals = await import(slotSignalsUrl);
      resolvers = Object.values(signals).filter((candidate) =>
        candidate && typeof candidate.resolve === "function" &&
        typeof candidate.createSubscriberAtom === "function"
      );
    }
    const queue = [root[reactKey].stateNode?.current ?? root[reactKey]];
    const seen = new Set();
    const queryClients = new Set();
    let found = null;
    let sourceParts = null;
    while (queue.length && seen.size < 30000) {
      const fiber = queue.pop();
      if (!fiber || seen.has(fiber)) continue;
      seen.add(fiber);
      const values = [fiber.memoizedProps?.value];
      let dependency = fiber.dependencies?.firstContext;
      while (dependency) { values.push(dependency.memoizedValue); dependency = dependency.next; }
      for (const value of values) {
        if (
          value && typeof value.getQueryCache === "function" &&
          typeof value.getQueryData === "function"
        ) queryClients.add(value);
        if (sourceParts || !(value instanceof Map)) continue;
        if (!slotSignalsUrl) {
          for (const resolver of resolvers) {
            const node = value.get(resolver.scope.id);
            if (node?.token !== resolver.scope || node.graph?.disposed) continue;
            try {
              const signal = resolver.resolve(node, value);
              const slots = signal.get();
              if (!validSlots(slots)) continue;
              if (node.queryClient?.getQueryCache) queryClients.add(node.queryClient);
              found = slots;
              sourceParts = { node, signal };
              break;
            } catch {}
          }
          continue;
        }
        for (const node of value.values()) {
          if (!node?.store || typeof node.store.get !== "function") continue;
          for (const resolver of resolvers) {
            try {
              const slots = node.store.get(resolver.resolve(node, value));
              if (validSlots(slots)) {
                found = slots;
                sourceParts = { node, resolver, contextMap: value };
                break;
              }
            } catch {}
          }
          if (sourceParts) break;
        }
      }
      queue.push(fiber.child, fiber.sibling);
    }
    if (!found || !sourceParts) {
      delete globalThis[bridgeKey];
      throw new Error("Codex Micro slot store was not found");
    }
    return {
      slots: found,
      source: {
        root,
        ...sourceParts,
        queryClients: [...queryClients]
      }
    };
  };
  const resolvedSource = await resolveSlotSnapshot({
    source: globalThis[sourceKey],
    root,
    refreshMs: ${SLOT_SOURCE_REFRESH_MS},
    discover: discoverSource,
    invalidate: () => { delete globalThis[sourceKey]; }
  }).catch((error) => {
    // After a failed snapshot the adapter may switch to local-only and
    // never deliver a physical key-up to this renderer.
    ${RELEASE_DICTATION};
    throw error;
  });
  const source = resolvedSource.source;
  const found = resolvedSource.slots;
  const queryClients = new Set(source.queryClients ?? []);
  const cacheHit = resolvedSource.cacheHit;
  if (!cacheHit) globalThis[sourceKey] = source;
  let usage = null;
  const findRateLimitPayload = ${findRateLimitPayload.toString()};
  const normalizeUsageWindow = ${normalizeUsageWindow.toString()};
  const selectRateLimitUsage = ${selectRateLimitUsage.toString()};
  for (const queryClient of queryClients) {
    try {
      const queries = queryClient.getQueryCache().getAll();
      const selected = selectRateLimitUsage(queries, Date.now());
      const query = selected.refreshQuery;
      const now = Date.now();
      const updatedAt = Number(query?.state?.dataUpdatedAt) || 0;
      const refreshKey = Symbol.for("codex-keyboard-rate-limit-refresh-at");
      const lastAttempt = Number(globalThis[refreshKey]) || 0;
      if (
        query && typeof query.fetch === "function" &&
        now - updatedAt >= ${USAGE_REFRESH_MS} && now - lastAttempt >= ${USAGE_REFRESH_MS}
      ) {
        globalThis[refreshKey] = now;
        try { Promise.resolve(query.fetch()).catch(() => {}); } catch {}
      }
      if (!selected.usage) continue;
      usage = selected.usage;
      break;
    } catch {}
  }
  const active = document.querySelector("[data-app-action-sidebar-thread-id][data-app-action-sidebar-thread-active=true]")
    ?? document.querySelector("[data-app-action-sidebar-thread-id][aria-current=page]");
  const activeThreadKey = document.querySelector("[data-above-composer-conversation-id]")
    ?.getAttribute("data-above-composer-conversation-id")
    ?? active?.getAttribute("data-app-action-sidebar-thread-id")
    ?? null;
  const normalizeThreadKey = (value) => String(value ?? "").replace(/^local:/, "");
  return {
    activeThreadKey,
    slots: found.map((slot) => ({
      id: slot.id,
      threadKey: slot.threadKey ?? null,
      title: slot.title ?? slot.thread?.title ?? slot.task?.title ?? null,
      status: slot.status ?? "idle",
      selected: Boolean(slot.selected) || Boolean(
        activeThreadKey && normalizeThreadKey(slot.threadKey) === normalizeThreadKey(activeThreadKey)
      )
    })),
    usage,
    usageSource: "cdp",
    usageAvailable: Boolean(usage),
    bridgeSnapshot: {
      source: cacheHit ? "cache" : "discovery",
      renderer: source.signal ? "signals" : "legacy",
      durationMs: performance.now() - startedAt
    }
  };
})()`;

export function selectMainTarget(targets, port) {
  const pages = targets.filter((target) => {
    if (target.type !== "page" || /avatar-overlay|composition-surface/i.test(target.url)) return false;
    try {
      const page = new URL(target.url);
      const socket = new URL(target.webSocketDebuggerUrl);
      return page.protocol === "app:" && ["-", "codex"].includes(page.hostname) &&
        page.pathname === "/index.html" && socket.origin === `ws://127.0.0.1:${port}`;
    } catch { return false; }
  });
  return pages.find((target) => !new URL(target.url).search) ?? pages[0];
}

async function fetchJson(url, timeout = 1200) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: "error" });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return response.json();
}

async function discoverTarget() {
  const { stdout } = await execFileAsync("/bin/ps", ["-axo", "command="], { timeout: 4000 });
  for (const line of stdout.split("\n")) {
    if (!/\/(?:ChatGPT|Codex)\.app\/Contents\/MacOS\/(?:ChatGPT|Codex)\s/.test(line)) continue;
    if (!line.includes("--remote-debugging-address=127.0.0.1")) continue;
    const port = Number(line.match(/--remote-debugging-port(?:=|\s+)(\d+)/)?.[1]);
    if (!Number.isInteger(port)) continue;
    try {
      const target = selectMainTarget(await fetchJson(`http://127.0.0.1:${port}/json/list`), port);
      if (target) return target;
    } catch {}
  }
  throw new Error("Codex is not running with the local debug bridge");
}

export class CodexCdpClient {
  socket = null;
  connecting = null;
  nextId = 0;
  pending = new Map();
  lastSnapshot = null;

  async connect() {
    if (this.connecting) return this.connecting;
    if (this.socket?.readyState === WebSocket.OPEN) return;
    this.connecting = this.openRenderer();
    try {
      await this.connecting;
    } catch (error) {
      this.disconnect();
      throw error;
    } finally {
      this.connecting = null;
    }
  }

  async openRenderer() {
    const target = await discoverTarget();
    const socket = new WebSocket(target.webSocketDebuggerUrl, { handshakeTimeout: 3000 });
    await new Promise((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    socket.on("message", (raw) => this.handleMessage(String(raw)));
    const onDisconnect = () => { if (this.socket === socket) this.disconnect(); };
    socket.on("close", onDisconnect);
    socket.on("error", onDisconnect);
    this.socket = socket;
    await this.evaluate(ENABLE_EXPRESSION);
  }

  async snapshot() {
    await this.connect();
    try {
      this.lastSnapshot = await this.evaluate(SNAPSHOT_EXPRESSION);
      return this.lastSnapshot;
    } catch (error) {
      this.disconnect();
      throw error;
    }
  }

  async clickAgent(slot) {
    await this.connect();
    const snapshot = this.lastSnapshot ?? await this.snapshot();
    const agent = snapshot.slots[slot];
    if (!agent?.threadKey) throw new Error(`Agent slot ${slot + 1} is empty`);
    return this.clickThreadKey(agent.threadKey, slot);
  }

  async clickThread(threadId, slot = 0) {
    if (!this.lastSnapshot) await this.snapshot();
    return this.clickThreadKey(localThreadKey(threadId), slot);
  }

  async clickThreadKey(threadKey, slot) {
    if (this.lastSnapshot?.bridgeSnapshot?.renderer === "signals") {
      return this.signalAction("thread", true, validateThreadId(threadKey));
    }
    // Use the same native HID path as Codex Micro. The DOM click introduced
    // perceptible navigation scheduling; it is now only a non-blocking fallback.
    try {
      await this.dispatchAgent(slot, threadKey, 1);
      void (async () => {
        await new Promise((resolve) => setTimeout(resolve, 35));
        await this.dispatchAgent(slot, threadKey, 0);
        await this.activateThread(threadKey);
      })().catch(() => {});
    } catch {
      await this.activateThread(threadKey);
    }
  }

  async dispatchAgent(slot, threadKey, act) {
    return this.dispatchMicroMessage({
      type: "codex-micro-hid-event",
      event: { key: `AG0${slot}`, act, slot, threadKey }
    }, "codex-micro-hid-event");
  }

  async dispatchAction(key, act) {
    return this.dispatchMicroMessage({
      type: "codex-micro-hid-event",
      event: { key, act, slot: null, threadKey: null }
    }, "codex-micro-hid-event");
  }

  async dispatchNamedAction(action, pressed) {
    if (!Object.hasOwn(MICRO_ACTION_KEYS, action) && !RENDERER_ACTIONS.has(action)) {
      throw new Error(`Unsupported Codex bridge action: ${action}`);
    }
    if (!this.lastSnapshot) await this.snapshot();
    if (this.lastSnapshot?.bridgeSnapshot?.renderer === "signals") {
      return this.signalAction(action, pressed);
    }
    const key = MICRO_ACTION_KEYS[action];
    if (key) return this.dispatchAction(key, pressed ? 1 : 0);
    if (!pressed) return true;
    return this.dispatchRendererAction(action);
  }

  async signalAction(action, pressed, threadId = null) {
    return this.evaluate(`(${dispatchSignalAction.toString()})(
      globalThis[Symbol.for("codex-keyboard-signal-bridge")],
      ${JSON.stringify(action)}, ${Boolean(pressed)}, ${JSON.stringify(threadId)}
    )`);
  }

  async dispatchRendererAction(action) {
    await this.connect();
    const invoked = await this.evaluate(`(() => {
      const action = ${JSON.stringify(action)};
      const visible = (element) => element && element.offsetParent !== null;
      let target = null;
      if (action === "pin") {
        const active = document.querySelector(
          "[data-app-action-sidebar-thread-active=true]"
        ) ?? document.querySelector(
          "[data-app-action-sidebar-thread-id][aria-current=page]"
        );
        target = active && [...active.querySelectorAll("button")].find(
          (button) => visible(button) && ["Pin chat", "Unpin chat"].includes(
            button.getAttribute("aria-label")
          )
        );
      } else if (action === "new") {
        const buttons = [...document.querySelectorAll("button")].filter(visible);
        target = buttons.find(
          (button) => button.getAttribute("aria-label") === "New chat"
        ) ?? buttons.find(
          (button) => (button.innerText || "").trim() === "New chat"
        );
      }
      if (!target) return false;
      target.click();
      return true;
    })()`);
    if (!invoked) throw new Error(`Codex ${action} action is not available`);
    return true;
  }

  async dispatchComposerSteer() {
    if (!this.lastSnapshot) await this.snapshot();
    if (this.lastSnapshot?.bridgeSnapshot?.renderer === "signals") {
      return this.signalAction("steer", true);
    }
    await this.connect();
    const clicked = await this.evaluate(`(() => {
      const editor = [...document.querySelectorAll('[contenteditable="true"][role="textbox"]')]
        .find((element) => element.offsetParent !== null);
      if (!editor) throw new Error("Codex composer is not available");
      editor.focus();
      const steer = [...document.querySelectorAll('button')]
        .find((element) =>
          element.offsetParent !== null &&
          element.getAttribute("aria-label") === "Steer"
        );
      if (!steer) return false;
      steer.click();
      return true;
    })()`);
    if (!clicked) throw new Error("Codex Steer action is not available");
  }

  async dispatchJoystick(direction, distance) {
    const angle = { up: 0.75, right: 0, down: 0.25, left: 0.5 }[direction];
    if (angle === undefined) throw new Error(`Unknown joystick direction: ${direction}`);
    return this.dispatchMicroMessage({
      type: "codex-micro-joystick-event",
      event: { angle, distance }
    }, "codex-micro-joystick-event");
  }

  async dispatchMicroMessage(message, requiredHandler) {
    return this.evaluate(`(async () => {
      const cacheKey = Symbol.for("codex-keyboard-micro-bus");
      const bus = globalThis[cacheKey];
      if (!(bus?.handlers instanceof Map)) throw new Error("Codex Micro event bus is not ready");
      const dispatch = bus.dispatchHostMessage ?? bus.dispatchMessage;
      if ((bus.handlers.get(${JSON.stringify(requiredHandler)})?.size ?? 0) === 0) {
        dispatch.call(bus, ${JSON.stringify(DEVICE_STATE)});
      }
      if (!bus.handlers.get(${JSON.stringify(requiredHandler)})?.size) {
        throw new Error("Codex Micro input handler is not ready");
      }
      dispatch.call(bus, ${JSON.stringify(message)});
      return true;
    })()`);
  }

  async activateThread(threadKey) {
    return this.evaluate(`(async () => {
      const key = ${JSON.stringify(threadKey)};
      const normalize = (value) => String(value ?? "").replace(/^local:/, "");
      const current = () => document.querySelector("[data-above-composer-conversation-id]")
        ?.getAttribute("data-above-composer-conversation-id")
        ?? document.querySelector("[data-app-action-sidebar-thread-id][data-app-action-sidebar-thread-active=true]")
          ?.getAttribute("data-app-action-sidebar-thread-id");
      if (normalize(current()) === normalize(key)) return true;
      const item = [...document.querySelectorAll("[data-app-action-sidebar-thread-id]")]
        .find((el) => normalize(el.getAttribute("data-app-action-sidebar-thread-id")) === normalize(key));
      if (!item) throw new Error("Task is not loaded in the Codex sidebar");
      (item.querySelector("button,a,[role=button],[role=link]") ?? item).click();
      return true;
    })()`);
  }

  evaluate(expression) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("Codex bridge is disconnected"));
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Codex runtime response timed out"));
      }, 7000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({
        id,
        method: "Runtime.evaluate",
        params: { expression, awaitPromise: true, returnByValue: true }
      }));
    });
  }

  handleMessage(raw) {
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) return pending.reject(new Error(message.error.message));
    if (message.result?.exceptionDetails) {
      return pending.reject(new Error(
        message.result.exceptionDetails.exception?.description
        ?? message.result.exceptionDetails.text
        ?? "Codex evaluation failed"
      ));
    }
    pending.resolve(message.result?.result?.value);
  }

  disconnect() {
    const socket = this.socket;
    this.socket = null;
    this.lastSnapshot = null;
    if (socket?.readyState === WebSocket.OPEN) socket.close();
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error("Codex bridge disconnected"));
    }
    this.pending.clear();
  }
}
