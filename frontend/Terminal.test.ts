import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { Channel } from "@tauri-apps/api/core";
import { WebglAddon } from "@xterm/addon-webgl";
import type { ITerminalAddon, ITerminalOptions } from "@xterm/xterm";
import { mount as mountComponent, unmount } from "svelte";
import * as originalApi from "./api";
import type { Session, Settings } from "./model";
import { browser, settle } from "./test/dom";
import { reactiveProps } from "./test/reactive-props.svelte.ts";

const api = { ...originalApi };
const xterm = { ...(await import("@xterm/xterm")) };
const addon = { ...(await import("@xterm/addon-fit")) };
const previousStyle = globalThis.getComputedStyle;
const previousObserver = globalThis.ResizeObserver;
const previousFrame = globalThis.requestAnimationFrame;
const previousCancelFrame = globalThis.cancelAnimationFrame;
const previousNavigator = Object.getOwnPropertyDescriptor(
  globalThis,
  "navigator",
);
globalThis.getComputedStyle = browser.getComputedStyle.bind(
  browser,
) as unknown as typeof getComputedStyle;
globalThis.ResizeObserver = browser.ResizeObserver as typeof ResizeObserver;
globalThis.requestAnimationFrame = browser.requestAnimationFrame.bind(
  browser,
) as unknown as typeof requestAnimationFrame;
globalThis.cancelAnimationFrame = browser.cancelAnimationFrame.bind(
  browser,
) as unknown as typeof cancelAnimationFrame;
const readClipboard = mock(async (_command: string) => "pasted command");
Reflect.set(window, "__TAURI_INTERNALS__", {
  transformCallback: () => 1,
  invoke: readClipboard,
});
const pasted = mock((_text: string) => {});
const osDetected = mock((_id: string, _os: string) => {});
const copy = mock(async (_text: string) => {});
const loadRenderer = mock((_addon: WebglAddon) => {});
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: browser.navigator,
});
Object.defineProperty(browser.navigator, "clipboard", {
  configurable: true,
  value: { writeText: copy },
});

let terminalInput: ((data: string) => void) | undefined;
const terminals: FakeTerminal[] = [];
class FakeTerminal {
  rows = 24;
  cols = 80;
  options: ITerminalOptions;
  selection = "";
  keyHandler: ((event: KeyboardEvent) => boolean) | undefined;
  constructor(options: ITerminalOptions) {
    this.options = { ...options };
    terminals.push(this);
  }
  osc: ((data: string) => boolean) | undefined;
  parser = {
    registerOscHandler: (_code: number, handler: (data: string) => boolean) => {
      this.osc = handler;
    },
  };
  paste(text: string) {
    pasted(text);
  }
  loadAddon(addon: ITerminalAddon) {
    if (addon instanceof WebglAddon) loadRenderer(addon);
  }
  open() {}
  attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
    this.keyHandler = handler;
  }
  hasSelection() {
    return this.selection.length > 0;
  }
  getSelection() {
    return this.selection;
  }
  onData(handler: (data: string) => void) {
    terminalInput = handler;
    return { dispose() {} };
  }
  onBell() {
    return { dispose() {} };
  }
  onResize() {
    return { dispose() {} };
  }
  write() {}
  writeln = mock(() => {});
  focus() {}
  dispose() {}
}
mock.module("@xterm/xterm", () => ({ Terminal: FakeTerminal }));
mock.module("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));
let output: Channel<unknown>;
let failStart = false;
let failAnswer = false;
let resolveStart: ((id: string) => void) | undefined;
let deferStart = false;
const invoke = mock(async (name: string, args?: Record<string, unknown>) => {
  if (name === "answer_host_key" && failAnswer)
    throw new Error("Confirmation expired");
  if (name !== "start_session") return;
  output = args?.onOutput as typeof output;
  if (failStart) throw new Error("SSH unavailable");
  if (deferStart)
    return new Promise<string>((resolve) => {
      resolveStart = resolve;
    });
  return "session-test";
});
mock.module("./api", () => ({ ...api, native: invoke }));
const { default: TerminalPane } = await import("./TerminalPane.svelte");
let root: Record<string, unknown> | undefined;
let container: HTMLDivElement;
const trustChanged = mock(() => {});
const close = mock(() => {});
const session: Session = {
  id: "session-test",
  host: {
    id: "host",
    name: "Test",
    address: "test.example.com",
    port: 22,
    username: "",
    keyId: "",
    agentForwarding: false,
    startup: "",
    jump: "",
    proxy: "",
    env: "",
    utf8: true,
    mosh: false,
    system: "Server",
  },
};
const settings: Settings = {
  autoReconnect: false,
  bell: false,
  optionAsMeta: false,
  emulator: "xterm-256color",
  font: "monospace",
  fontSize: 14,
  lineHeight: 1.2,
  theme: "Graphite",
  highlighting: true,
  detectOS: false,
  postQuantum: true,
};
beforeEach(() => {
  osDetected.mockClear();
  pasted.mockClear();
  failStart = false;
  terminalInput = undefined;
  terminals.length = 0;
  failAnswer = false;
  deferStart = false;
  resolveStart = undefined;
  copy.mockReset();
  copy.mockResolvedValue(undefined);
  loadRenderer.mockReset();
  readClipboard.mockReset();
  readClipboard.mockResolvedValue("pasted command");
  invoke.mockClear();
  trustChanged.mockClear();
  close.mockClear();
  container = document.createElement("div");
  document.body.append(container);
});
afterEach(async () => {
  if (root) await unmount(root);
  root = undefined;
  container.remove();
});
afterAll(() => {
  mock.module("./api", () => api);
  mock.module("@xterm/xterm", () => xterm);
  mock.module("@xterm/addon-fit", () => addon);
  globalThis.getComputedStyle = previousStyle;
  globalThis.ResizeObserver = previousObserver;
  globalThis.requestAnimationFrame = previousFrame;
  globalThis.cancelAnimationFrame = previousCancelFrame;
  if (previousNavigator)
    Object.defineProperty(globalThis, "navigator", previousNavigator);
  else Reflect.deleteProperty(globalThis, "navigator");
});
const props = reactiveProps({
  session,
  active: false,
  focusRequest: 0,
  settings,
  onClose: close,
  onOS: osDetected,
  onTrustChanged: trustChanged,
});
async function mount(active = false, preferences = settings) {
  props.active = active;
  props.settings = preferences;
  if (!root) root = mountComponent(TerminalPane, { target: container, props });
  await settle();
}
const reconnect = () =>
  [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Reconnect"),
  );
async function emit(message: unknown) {
  await settle(() => output.onmessage(message));
}
async function terminalKey(options: KeyboardEventInit = {}, type = "keydown") {
  const event = new window.KeyboardEvent(type, {
    code: "KeyC",
    key: "C",
    ctrlKey: true,
    shiftKey: true,
    cancelable: true,
    ...options,
  });
  let process = true;
  await settle(() => {
    process = terminals[0]?.keyHandler?.(event) ?? true;
    if (process && type === "keydown") terminalInput?.("\x03");
  });
  return { event, process };
}
test("Ctrl+Shift+C copies the terminal selection without sending a shell interrupt", async () => {
  await mount(true);
  if (terminals[0]) terminals[0].selection = "selected output\nUnicode: Привет";
  const { event, process } = await terminalKey();
  expect(copy).toHaveBeenCalledWith("selected output\nUnicode: Привет");
  expect(process).toBe(false);
  expect(event.defaultPrevented).toBe(true);
  expect(
    invoke.mock.calls.filter(([name]) => name === "write_session"),
  ).toHaveLength(0);
});
test("Ctrl+Shift+C without a selection preserves the clipboard and does not interrupt SSH", async () => {
  await mount(true);
  const { event, process } = await terminalKey();
  expect(copy).not.toHaveBeenCalled();
  expect(process).toBe(false);
  expect(event.defaultPrevented).toBe(true);
  expect(
    invoke.mock.calls.filter(([name]) => name === "write_session"),
  ).toHaveLength(0);
});
test("ordinary Ctrl+C still reaches the shell even when text is selected", async () => {
  await mount(true);
  if (terminals[0]) terminals[0].selection = "selected output";
  const { event, process } = await terminalKey({ key: "c", shiftKey: false });
  expect(copy).not.toHaveBeenCalled();
  expect(process).toBe(false);
  expect(event.defaultPrevented).toBe(true);
  expect(invoke).toHaveBeenCalledWith("write_session", {
    id: session.id,
    data: "\x03",
  });
});
test.each([
  { ctrlKey: false, metaKey: true, shiftKey: false },
  { altKey: true },
  { isComposing: true },
])(
  "copy binding leaves other shortcuts and composition to xterm: %j",
  async (options) => {
    await mount(true);
    if (terminals[0]) terminals[0].selection = "selected output";
    const { event, process } = await terminalKey(options);
    expect(copy).not.toHaveBeenCalled();
    expect(process).toBe(true);
    expect(event.defaultPrevented).toBe(false);
  },
);
test("key repeats, keypress, and keyup do not copy the selection again", async () => {
  await mount(true);
  if (terminals[0]) terminals[0].selection = "selected output";
  expect((await terminalKey({ repeat: true })).process).toBe(false);
  await terminalKey({}, "keypress");
  await terminalKey({}, "keyup");
  expect(copy).not.toHaveBeenCalled();
});
test("clipboard write failures are visible without sending terminal input", async () => {
  await mount(true);
  if (terminals[0]) terminals[0].selection = "selected output";
  copy.mockRejectedValue(new Error("Clipboard unavailable"));
  const { process } = await terminalKey();
  expect(process).toBe(false);
  expect(container.textContent).toContain(
    "Could not copy terminal selection: Error: Clipboard unavailable",
  );
  expect(
    invoke.mock.calls.filter(([name]) => name === "write_session"),
  ).toHaveLength(0);
});
test("an unavailable clipboard API reports an error instead of interrupting SSH", async () => {
  await mount(true);
  if (terminals[0]) terminals[0].selection = "selected output";
  Object.defineProperty(browser.navigator, "clipboard", { value: undefined });
  try {
    expect((await terminalKey()).process).toBe(false);
    expect(copy).not.toHaveBeenCalled();
    expect(container.textContent).toContain("clipboard unavailable");
    expect(
      invoke.mock.calls.filter(([name]) => name === "write_session"),
    ).toHaveLength(0);
  } finally {
    Object.defineProperty(browser.navigator, "clipboard", {
      value: { writeText: copy },
    });
  }
});
test("JetBrains Mono uses installed upstream or Nerd Font families", async () => {
  await mount(true, { ...settings, font: "JetBrains Mono" });
  expect(terminals[0]?.options.fontFamily).toBe(
    '"JetBrains Mono", "JetBrainsMono Nerd Font Mono", "JetBrainsMono Nerd Font", monospace',
  );
});
test("live font changes keep a monospace fallback without restarting SSH", async () => {
  await mount();
  await mount(true, { ...settings, font: "Unavailable Font" });
  expect(terminals[0]?.options.fontFamily).toBe(
    '"Unavailable Font", monospace',
  );
  await mount(true, { ...settings, font: "DejaVu Sans Mono" });
  expect(terminals[0]?.options.fontFamily).toBe(
    '"DejaVu Sans Mono", monospace',
  );
  await mount(true);
  expect(terminals[0]?.options.fontFamily).toBe("monospace");
  expect(terminals).toHaveLength(1);
  expect(
    invoke.mock.calls.filter(([name]) => name === "start_session"),
  ).toHaveLength(1);
});
test("terminal viewport padding matches each theme instead of xterm's black default", async () => {
  const style = document.createElement("style");
  style.textContent =
    (await Bun.file(
      new URL("../node_modules/@xterm/xterm/css/xterm.css", import.meta.url),
    ).text()) +
    (await Bun.file(new URL("./style.css", import.meta.url)).text());
  document.head.append(style);
  const surface = document.createElement("div");
  const element = document.createElement("div");
  element.className = "xterm";
  const viewport = document.createElement("div");
  viewport.className = "xterm-viewport";
  element.append(viewport);
  surface.append(element);
  container.append(surface);
  try {
    for (const theme of ["graphite", "midnight", "paper"]) {
      surface.className = `terminal-surface ${theme}`;
      const background = getComputedStyle(surface).backgroundColor;
      expect(background).not.toBe("");
      expect(background).not.toBe("rgb(0, 0, 0)");
      expect(getComputedStyle(viewport).backgroundColor).toBe(background);
    }
  } finally {
    style.remove();
  }
});
test("dark terminal themes blend ANSI black Powerline segments into the terminal background", async () => {
  const style = document.createElement("style");
  style.textContent = await Bun.file(
    new URL("./style.css", import.meta.url),
  ).text();
  document.head.append(style);
  try {
    for (const theme of ["Graphite", "Midnight"] as const) {
      await mount(true, { ...settings, theme });
      const palette = terminals[0]?.options.theme;
      expect(palette?.background).toBeTruthy();
      expect(palette?.black).toBe(palette?.background);
    }
    await mount(true, { ...settings, theme: "Paper" });
    expect(terminals[0]?.options.theme?.black).toBeUndefined();
  } finally {
    style.remove();
  }
});
test("terminal sessions still run if the webview cannot load the Powerline renderer", async () => {
  loadRenderer.mockImplementationOnce(() => {
    throw new Error("WebGL is unavailable");
  });
  await mount(true);
  expect(loadRenderer).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain("Running");
  expect(terminals[0]?.options.theme).toMatchObject({
    blue: "#8cafe0",
    green: "#8ac5a1",
    yellow: "#d6be89",
    cursor: "#84d5b3",
  });
});
test("terminal fitting leaves room for padding around every row and column", async () => {
  const style = document.createElement("style");
  style.textContent = await Bun.file(
    new URL("./style.css", import.meta.url),
  ).text();
  document.head.append(style);
  const surface = document.createElement("div");
  surface.className = "terminal-surface";
  surface.style.width = "800px";
  surface.style.height = "400px";
  const element = document.createElement("div");
  element.className = "xterm";
  surface.append(element);
  container.append(surface);
  const fit = new addon.FitAddon();
  fit.activate({
    element,
    options: { scrollback: 0 },
    _core: {
      _renderService: {
        dimensions: { css: { cell: { width: 8, height: 20 } } },
      },
    },
  } as unknown as Parameters<typeof fit.activate>[0]);
  try {
    const dimensions = fit.proposeDimensions();
    expect(dimensions).toEqual({ cols: 96, rows: 18 });
    const parentStyle = getComputedStyle(surface);
    const terminalStyle = getComputedStyle(element);
    const padding = (value: string) => Number.parseFloat(value) || 0;
    const availableHeight =
      400 -
      padding(parentStyle.paddingTop) -
      padding(parentStyle.paddingBottom);
    const availableWidth =
      800 -
      padding(parentStyle.paddingLeft) -
      padding(parentStyle.paddingRight);
    expect(
      (dimensions?.rows ?? 0) * 20 +
        padding(terminalStyle.paddingTop) +
        padding(terminalStyle.paddingBottom),
    ).toBeLessThanOrEqual(availableHeight);
    expect(
      (dimensions?.cols ?? 0) * 8 +
        padding(terminalStyle.paddingLeft) +
        padding(terminalStyle.paddingRight),
    ).toBeLessThanOrEqual(availableWidth);
  } finally {
    fit.dispose();
    style.remove();
  }
});
test("a clean exit without a logout request leaves the tab open", async () => {
  deferStart = true;
  await mount();
  expect(reconnect()).toBeUndefined();
  await settle(() => resolveStart?.("session-test"));
  expect(container.textContent).toContain("Running");
  expect(reconnect()).toBeUndefined();
  await emit({ type: "exit", code: 0, manual: false });
  expect(container.textContent).toContain("Disconnected");
  expect(reconnect()).toBeDefined();
  expect(terminals[0]?.writeln).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});
test("Ctrl+D is sent to SSH and a confirmed manual exit closes the tab", async () => {
  await mount(true);
  const { process } = await terminalKey({
    code: "KeyD",
    key: "d",
    shiftKey: false,
  });
  expect(process).toBe(false);
  expect(invoke).toHaveBeenCalledWith("write_session", {
    id: session.id,
    data: "\x04",
  });
  expect(close).not.toHaveBeenCalled();
  await emit({ type: "exit", code: 1, manual: true });
  expect(close).toHaveBeenCalledTimes(1);
});
test("automatic retries pause input until SSH restarts without writing status to the shell", async () => {
  await mount(true, { ...settings, autoReconnect: true });
  await emit({ type: "status", status: "Reconnecting" });
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "Reconnecting",
  );
  terminalInput?.("ignored");
  expect(invoke.mock.calls.some(([name]) => name === "write_session")).toBe(
    false,
  );
  await emit({ type: "status", status: "Running" });
  terminalInput?.("pwd");
  expect(invoke).toHaveBeenCalledWith("write_session", {
    id: session.id,
    data: "pwd",
  });
  await emit({ type: "exit", code: 255, manual: false });
  expect(terminals[0]?.writeln).not.toHaveBeenCalled();
  expect(terminals[0]?.options.disableStdin).toBe(true);
});
test("SSH errors offer reconnect and retry hides it until another failure", async () => {
  await mount();
  await emit({ type: "exit", code: 255, manual: false });
  expect(reconnect()).toBeDefined();
  expect(close).not.toHaveBeenCalled();
  await settle(() => reconnect()?.click());
  expect(reconnect()).toBeUndefined();
  expect(
    invoke.mock.calls.filter(([name]) => name === "start_session"),
  ).toHaveLength(2);
  await emit({ type: "status", status: "Reconnecting" });
  expect(reconnect()).toBeUndefined();
  await emit({ type: "exit", code: -1, manual: false });
  expect(reconnect()).toBeDefined();
});
test("start failures offer reconnect", async () => {
  failStart = true;
  await mount();
  expect(container.textContent).toContain("SSH unavailable");
  expect(reconnect()).toBeDefined();
});
test("an early exit is not overwritten by the start acknowledgement", async () => {
  deferStart = true;
  await mount();
  await emit({ type: "exit", code: 255, manual: false });
  await settle(() => resolveStart?.("session-test"));
  expect(container.textContent).toContain("Disconnected");
  expect(reconnect()).toBeDefined();
});
test("trust notifications refresh host fingerprints and late messages are ignored", async () => {
  await mount();
  await emit({ type: "data", data: [65] });
  expect(trustChanged).not.toHaveBeenCalled();
  await emit({ type: "trustchanged" });
  expect(trustChanged).toHaveBeenCalledTimes(1);
  if (root) await unmount(root);
  root = undefined;
  await emit({ type: "trustchanged" });
  expect(trustChanged).toHaveBeenCalledTimes(1);
});

const hostKey = {
  id: "request-1",
  host: "[test.example.com]:2222",
  kind: "ssh-ed25519",
  fingerprint: "SHA256:server-key",
};
async function clickAction(label: string) {
  const button = [
    ...container.querySelectorAll<HTMLButtonElement>("dialog button"),
  ].find((button) => button.textContent?.trim() === label);
  expect(button).toBeDefined();
  await settle(() => button?.click());
}
test.each([
  ["Continue once", "once"],
  ["Trust and continue", "save"],
])(
  "host verification action %s sends only the pending request decision",
  async (label, decision) => {
    await mount(true);
    await emit({ type: "hostkey", request: hostKey });
    const dialog = container.querySelector("dialog[open]");
    expect(dialog?.textContent).toContain(hostKey.host);
    expect(dialog?.textContent).toContain(hostKey.kind);
    expect(dialog?.textContent).toContain(hostKey.fingerprint);
    await clickAction(label);
    expect(invoke).toHaveBeenCalledWith("answer_host_key", {
      id: session.id,
      requestId: hostKey.id,
      decision,
    });
    expect(container.querySelector("dialog")).toBeNull();
    expect(trustChanged).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  },
);
test("aborting or dismissing host verification closes the login", async () => {
  await mount(true);
  await emit({ type: "hostkey", request: hostKey });
  await clickAction("Abort login");
  expect(invoke).toHaveBeenCalledWith("answer_host_key", {
    id: session.id,
    requestId: hostKey.id,
    decision: "abort",
  });
  expect(close).toHaveBeenCalledTimes(1);
});
test("Escape aborts verification and connection exit removes pending dialogs", async () => {
  await mount(true);
  await emit({ type: "hostkey", request: hostKey });
  await settle(() =>
    container.querySelector("dialog")?.dispatchEvent(
      new window.KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(close).toHaveBeenCalledTimes(1);
  await emit({ type: "exit", code: 255, manual: false });
  expect(container.querySelector("dialog")).toBeNull();
});
test("failed approval stays visible with an error and can still be aborted", async () => {
  failAnswer = true;
  await mount(true);
  await emit({ type: "hostkey", request: hostKey });
  await clickAction("Trust and continue");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Confirmation expired",
  );
  expect(container.querySelector("dialog[open]")).not.toBeNull();
  await clickAction("Abort login");
  expect(close).toHaveBeenCalledTimes(1);
});
test("background verification waits for its tab and start acknowledgement does not hide it", async () => {
  deferStart = true;
  await mount();
  await emit({ type: "hostkey", request: hostKey });
  expect(container.querySelector("dialog")).toBeNull();
  await settle(() => resolveStart?.(session.id));
  expect(container.textContent).toContain("Awaiting host verification");
  await mount(true);
  expect(container.querySelector("dialog[open]")?.textContent).toContain(
    hostKey.fingerprint,
  );
});

test("terminal input pauses during verification and resumes after approval", async () => {
  await mount(true);
  await emit({ type: "hostkey", request: hostKey });
  await settle(() => terminalInput?.("yes\r"));
  expect(
    invoke.mock.calls.filter(([name]) => name === "write_session"),
  ).toHaveLength(0);
  await clickAction("Continue once");
  await settle(() => terminalInput?.("uptime\r"));
  expect(invoke).toHaveBeenCalledWith("write_session", {
    id: "session-test",
    data: "uptime\r",
  });
});

test("physical paste and shell controls work with Cyrillic key values", async () => {
  await mount(true);
  readClipboard.mockResolvedValue("echo Привет\necho hello");
  const { event, process } = await terminalKey({ code: "KeyV", key: "М" });
  expect(process).toBe(false);
  expect(event.defaultPrevented).toBe(true);
  expect(readClipboard).toHaveBeenCalledWith(
    "plugin:clipboard-manager|read_text",
    {},
    undefined,
  );
  expect(pasted).toHaveBeenCalledWith("echo Привет\necho hello");
  await terminalKey({ code: "KeyR", key: "к", shiftKey: false });
  expect(invoke).toHaveBeenCalledWith("write_session", {
    id: session.id,
    data: "\x12",
  });
});
test("holding the paste shortcut does not read the clipboard again", async () => {
  await mount(true);
  expect((await terminalKey({ code: "KeyV", repeat: true })).process).toBe(
    false,
  );
  expect(readClipboard).not.toHaveBeenCalled();
  expect(pasted).not.toHaveBeenCalled();
});
test("native clipboard read failures are visible without pasting", async () => {
  await mount(true);
  readClipboard.mockRejectedValue("Clipboard unavailable");
  await terminalKey({ code: "KeyV" });
  expect(container.textContent).toContain(
    "Could not paste: Clipboard unavailable",
  );
  expect(pasted).not.toHaveBeenCalled();
});
test("clipboard text is discarded if host verification starts during the read", async () => {
  await mount(true);
  const { promise, resolve } = Promise.withResolvers<string>();
  readClipboard.mockReturnValue(promise);
  await terminalKey({ code: "KeyV" });
  await emit({ type: "hostkey", request: hostKey });
  await settle(() => resolve("pasted command"));
  expect(pasted).not.toHaveBeenCalled();
});
test("OS markers respect detection settings and font size uses points", async () => {
  await mount(true);
  expect(terminals[0]?.options.allowTransparency).toBe(true);
  expect(terminals[0]?.options.fontSize).toBeCloseTo((14 * 96) / 72);
  terminals[0]?.osc?.("tabius-os=ubuntu");
  expect(osDetected).not.toHaveBeenCalled();
  await mount(true, { ...settings, detectOS: true });
  terminals[0]?.osc?.("tabius-os=ubuntu");
  expect(osDetected).toHaveBeenCalledWith(session.host.id, "ubuntu");
});
