import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { CodexCdpClient, readCachedSlotSource, selectMainTarget } from "../src/bridge/codex-cdp.mjs";
import { discoverSignalBridge, dispatchSignalAction } from "../src/bridge/renderer.mjs";

const id = "f6805b8a-332a-43a0-a118-52d3e59542f6";
const entry = "app://-/assets/345.abcdef0123.js";

function renderer() {
  const events = [];
  const scope = { id: Symbol() };
  const node = { token: scope, graph: { disposed: false } };
  const slots = Array.from({ length: 6 }, (_, id) => ({ id, status: "off" }));
  const signal = { get: () => slots };
  const maps = new Map([[scope.id, node]]);
  const resolver = { scope, resolve: (current, map) => {
    assert.equal(current, node);
    assert.equal(map, maps);
    return signal;
  } };
  const bus = {
    handlers: { "navigate-to-route": new Set([() => {}]) },
    dispatchHostMessage: (message) => events.push(message)
  };
  // Compact fixture for the renderer's numeric entry, lazy Micro model, and
  // already evaluated command/router exports. No production hashes or IDs.
  const factory = (source) => Object.assign(() => {}, { toString: () => source });
  const runtime = (key) => {
    assert.equal(key, "model");
    return { resolver, other: { scope, resolve: () => ({ get: () => ({}) }) } };
  };
  runtime.m = {
    unrelated: factory("not a command"),
    loader: factory('r.e(123).then(()=>r("component"))).CodexMicroBridge'),
    commands: factory("windows.show_home toggle-thread-pin keyboard_shortcut"),
    router: factory("dispatchHostMessage( hostMessageInterceptors bufferedMessages")
  };
  runtime.e = async (chunk) => {
    assert.equal(chunk, 123);
    runtime.m.model = factory(".agentSource .lightingAutoOff selectedThreadKey");
    runtime.m.component = factory(
      'var v=r("dict");"start"===k?v.a.emit():v.b.emit();m.subscribeInput("codex_micro_hid")'
    );
  };
  function send(command, _, source) {
    events.push([command, source]);
    return command !== "composer.steer";
  }
  runtime.c = {
    commands: { exports: { execute(a,b,c){return send(a,void 0,b,c)} } },
    router: { exports: { bus } }
  };
  const root = {
    __reactContainer$test: {
      stateNode: { current: { dependencies: { firstContext: { memoizedValue: maps } } } }
    }
  };
  const context = {
    Map, performance,
    document: {
      scripts: [{ type: "module", src: entry }],
      getElementById: () => root,
      querySelectorAll: () => [],
      querySelector: () => null
    },
    load: async (url) => {
      assert.equal(url, entry);
      return { __webpack_require__: runtime };
    }
  };
  const client = new CodexCdpClient();
  client.connect = async () => {};
  client.evaluate = async (expression) =>
    runInNewContext(expression.replaceAll("import(url)", "load(url)"), context);
  return { client, runtime, slots, events, node, root, signal, bus };
}

test("a numeric renderer entry supplies live signal slots and refreshes the selected key", async () => {
  const { client, slots } = renderer();
  const first = await client.snapshot();
  assert.equal(first.bridgeSnapshot.renderer, "signals");
  assert.equal(first.bridgeSnapshot.source, "discovery");
  assert.equal(first.slots.length, 6);
  Object.assign(slots[2], { status: "working", selected: true, threadKey: "local:" + id });
  const next = await client.snapshot();
  assert.equal(next.bridgeSnapshot.source, "cache");
  assert.equal(next.slots[0].threadKey, null);
  assert.equal(next.slots[2].threadKey, "local:" + id);
  assert.equal(next.slots[2].status, "working");
  assert.equal(next.slots[2].selected, true);
  slots[4].id = 0;
  await assert.rejects(client.snapshot(), /slot store was not found/);
});

test("disposed renderer graphs and replaced roots invalidate the signal cache", () => {
  const { root, node, signal, slots } = renderer();
  const source = { root, node, signal, discoveredAt: 1234 };
  assert.equal(readCachedSlotSource(source, root, 1235), slots);
  assert.equal(readCachedSlotSource(source, {}, 1235), null);
  node.graph.disposed = true;
  assert.equal(readCachedSlotSource(source, root, 1235), null);
});

test("renderer commands run once and an unavailable Steer never submits", async () => {
  const { client, events } = renderer();
  await client.snapshot();
  for (const action of ["fast", "pin", "new", "fork", "submit"]) {
    await client.dispatchNamedAction(action, true);
    await client.dispatchNamedAction(action, false);
  }
  await assert.rejects(client.dispatchComposerSteer(), /steer action is not available/);
  await assert.rejects(client.dispatchNamedAction("unknown", true), /Unsupported/);
  assert.deepEqual(events, [
    "composer.toggleFastMode", "toggleThreadPin", "newTask", "forkThread",
    "composer.submit", "composer.steer"
  ].map((command) => [command, "codex_micro_hid"]));
});

test("the first command after a disconnect rediscovers the renderer", async () => {
  const { client, events } = renderer();
  await client.dispatchNamedAction("fast", true);
  client.disconnect();
  await assert.rejects(client.dispatchComposerSteer(), /steer action is not available/);
  assert.deepEqual(events.map(([command]) => command), ["composer.toggleFastMode", "composer.steer"]);
});

test("navigation uses the displayed thread even after a slot change", async () => {
  const { client, events, bus, slots } = renderer();
  slots[1].threadKey = "local:" + id;
  await client.snapshot();
  const temp = "client-new-thread:" + id;
  await client.clickThread("local:" + temp, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "navigate-to-route");
  assert.equal(events[0].threadSelection.kind, "local");
  assert.equal(events[0].threadSelection.conversationId, temp);
  assert.equal(events[0].path, "/local/" + encodeURIComponent(temp));
  bus.handlers["navigate-to-route"].clear();
  await assert.rejects(client.clickThread(id), /not ready/);
  await assert.rejects(client.clickThread("bad/key"), /Invalid/);
  assert.equal(events.length, 1);
});

test("incomplete renderer services do not report a working bridge", async () => {
  const { client, runtime } = renderer();
  delete runtime.c.commands;
  await assert.rejects(client.snapshot(), /Waiting for Codex/);
  delete runtime.m.model;
  delete runtime.m.loader;
  await assert.rejects(discoverSignalBridge(runtime), /signal module was not found/);
});

test("Mic follows the late-mounted dictation service and ignores duplicate phases", async () => {
  const { runtime, events } = renderer();
  const bridge = await discoverSignalBridge(runtime);
  const mic = (pressed) => dispatchSignalAction(bridge, "mic", pressed);
  assert.throws(() => mic(true), /dictation is not available/);
  runtime.c.dict = { exports: {
    a: { emit: () => events.push("start") }, b: { emit: () => events.push("stop") }
  } };
  for (const pressed of [false, true, true, false, false]) mic(pressed);
  assert.deepEqual(events, ["start", "stop"]);
});

test("a failed slot rescan releases dictation on the original service", async () => {
  const { client, runtime, slots, events } = renderer();
  runtime.c.dict = { exports: {
    a: { emit: () => events.push("start") }, b: { emit: () => events.push("stop") }
  } };
  await client.snapshot();
  await client.dispatchNamedAction("mic", true);
  delete runtime.c.dict;
  slots[3].id = -1;
  await assert.rejects(client.snapshot(), /slot store was not found/);
  slots[3].id = 3;
  await client.snapshot();
  await client.dispatchNamedAction("mic", false);
  assert.deepEqual(events, ["start", "stop"]);
});

test("renderer selection requires a Codex main page on the discovered loopback port", () => {
  const page = {
    type: "page", url: "app://-/index.html",
    webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/primary"
  };
  const unrelated = [
    { ...page, url: "app://other/index.html" },
    { ...page, url: "app://-/index.html?avatar-overlay" },
    { ...page, webSocketDebuggerUrl: "ws://127.0.0.1:9333/devtools/page/1" },
    { ...page, webSocketDebuggerUrl: "ws://example.org:9222/devtools/page/1" }
  ];
  assert.equal(selectMainTarget(unrelated, 9222), undefined);
  const old = { ...page, url: "app://codex/index.html?initialRoute=home" };
  assert.equal(selectMainTarget([...unrelated, old], 9222), old);
  assert.equal(selectMainTarget([...unrelated, old, page], 9222), page);
});

test("parallel CDP callers share initialization and recover after failure", async () => {
  const client = new CodexCdpClient();
  let attempts = 0;
  client.openRenderer = async () => {
    if (++attempts === 1) throw new Error("not ready");
  };
  const first = await Promise.allSettled([client.connect(), client.connect()]);
  assert.equal(attempts, 1);
  assert.ok(first.every((result) => result.status === "rejected"));
  await client.connect();
  assert.equal(attempts, 2);
});
