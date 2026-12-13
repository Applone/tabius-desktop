import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { mount as mountComponent, unmount } from "svelte";
import * as originalApi from "./api";
import type { Host, KnownHost, Settings, Workspace } from "./model";
import {
  chordLabel,
  keyChord,
  shortcutAction,
  shortcutDefaults,
} from "./shortcuts";
import { adjacentTab, cycleTab, reorderTabs } from "./tab-order";
import { browser, settle } from "./test/dom";
import MockTerminal, { mounts, unmounts } from "./test/MockTerminal.svelte";

const previousNavigator = Object.getOwnPropertyDescriptor(
  globalThis,
  "navigator",
);
const api = { ...originalApi };
const originalTerminal = { ...(await import("./TerminalPane.svelte")) };
mock.module("./TerminalPane.svelte", () => ({ default: MockTerminal }));
const settings: Settings = {
  autoReconnect: false,
  bell: false,
  optionAsMeta: true,
  emulator: "xterm-256color",
  font: "monospace",
  fontSize: 14,
  lineHeight: 1.2,
  theme: "Graphite",
  highlighting: true,
  detectOS: true,
  postQuantum: true,
};
function host(id: string, groupId = ""): Host {
  return {
    id,
    name: id,
    address: `${id}.example.com`,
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
    groupId,
  };
}
let workspace: Workspace;
let trustedHosts: KnownHost[] = [];
let sequence = 0;
const invoke = mock(
  async (name: string, args?: Record<string, unknown>): Promise<unknown> => {
    if (name === "list_system_fonts") return ["DejaVu Sans Mono"];
    if (name === "sftp_list")
      return {
        path: args?.id ? "/srv" : "/home/local",
        entries: [
          { name: "projects", directory: true, size: 0, modified: 0 },
          { name: "notes.txt", directory: false, size: 2048, modified: 0 },
        ],
      };
    if (
      name === "sftp_connect" ||
      name === "sftp_disconnect" ||
      name === "sftp_transfer" ||
      name === "write_session"
    )
      return;
    if (name === "known_hosts") return trustedHosts;
    if (name === "display_known") return args?.known ?? [];
    if (name === "prepare_session")
      return {
        id: `session-${++sequence}`,
        host: args?.host,
        forward: args?.forward,
      };
    if (name === "new_item")
      return args?.kind === "group"
        ? { id: "new-group", name: "" }
        : host("new-host");
    if (name === "edit_workspace" || name === "remove_item") {
      const current = args?.workspace as Workspace;
      if (args?.kind === "group") {
        const item = args?.item as { id: string; name: string };
        if (name === "remove_item")
          return {
            ...current,
            groups: current.groups?.filter((group) => group.id !== item.id),
            hosts: current.hosts.map((host) =>
              host.groupId === item.id ? { ...host, groupId: "" } : host,
            ),
          };
        return {
          ...current,
          groups: [
            ...(current.groups ?? []).filter((g) => g.id !== item.id),
            item,
          ],
        };
      }
      if (args?.kind === "host") {
        const item = args?.item as Host;
        return {
          ...current,
          hosts: [...current.hosts.filter((h) => h.id !== item.id), item],
        };
      }
    }
    throw new Error(`Unexpected command: ${name}`);
  },
);
const save = mock(async (next: Workspace) => {
  workspace = next;
});
mock.module("./api", () => ({
  ...api,
  desktop: true,
  loadWorkspace: async () => workspace,
  saveWorkspace: save,
  native: invoke,
}));
const { default: App } = await import("./App.svelte");
let root: Record<string, unknown> | undefined;
let container: HTMLDivElement;

afterAll(() => {
  mock.module("./api", () => api);
  mock.module("./TerminalPane.svelte", () => originalTerminal);
  if (previousNavigator)
    Object.defineProperty(globalThis, "navigator", previousNavigator);
  else Reflect.deleteProperty(globalThis, "navigator");
});

describe.each(["Linux x86_64", "MacIntel", "Win32"])(
  "workspace on %s",
  (platform) => {
    const primaryShift = {
      shiftKey: true,
      ctrlKey: platform !== "MacIntel",
      metaKey: platform === "MacIntel",
    };
    beforeEach(() => {
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: { platform },
      });
      Reflect.set(window, "__TAURI_INTERNALS__", {
        transformCallback: () => 1,
        unregisterCallback: () => {},
      });
      workspace = {
        hosts: [host("Alpha", "production"), host("Beta")],
        groups: [{ id: "production", name: "Production" }],
        keys: [],
        snippets: [],
        forwards: [],
        settings: { ...settings },
      };
      sequence = 0;
      trustedHosts = [];
      mounts.length = 0;
      unmounts.length = 0;
      invoke.mockClear();
      save.mockClear();
      container = document.createElement("div");
      document.body.append(container);
    });
    afterEach(async () => {
      if (root) await unmount(root);
      root = undefined;
      container.remove();
    });

    async function mount() {
      root = mountComponent(App, { target: container });
      await settle();
    }
    async function click(selector: string, label?: string) {
      const element = [
        ...container.querySelectorAll<HTMLElement>(selector),
      ].find(
        (element) =>
          label === undefined ||
          element.textContent?.trim() === label ||
          element.getAttribute("aria-label") === label,
      );
      expect(element).toBeDefined();
      await settle(() => element?.click());
    }
    async function key(
      code: string,
      init: KeyboardEventInit = {},
      target: Element | Window = window,
    ) {
      const event = new window.KeyboardEvent("keydown", {
        code,
        key: code.replace("Key", ""),
        bubbles: true,
        cancelable: true,
        ...init,
      });
      // Happy DOM conflates ordinary Alt with AltGraph; model ordinary key presses.
      const modifierState = event.getModifierState.bind(event);
      Object.defineProperty(event, "getModifierState", {
        value: (name: string) =>
          name === "AltGraph" ? false : modifierState(name),
      });
      await settle(() => {
        target.dispatchEvent(event);
      });
      return event;
    }
    async function input(selector: string, value: string) {
      const element = container.querySelector<HTMLInputElement>(selector);
      expect(element).not.toBeNull();
      await settle(() => {
        if (element) element.value = value;
        element?.dispatchEvent(new window.Event("input", { bubbles: true }));
      });
    }
    async function submit() {
      await settle(() => {
        container
          .querySelector("dialog form")
          ?.dispatchEvent(
            new window.Event("submit", { bubbles: true, cancelable: true }),
          );
      });
    }
    async function openHost(index = 0) {
      await click('button[aria-label="New tab"]');
      const buttons = container.querySelectorAll<HTMLButtonElement>(
        ".host-picker-list button",
      );
      await settle(() => buttons[index]?.click());
    }
    const selectedTab = () =>
      container
        .querySelector('[role="tab"][aria-selected="true"]')
        ?.getAttribute("aria-label");

    test("shortcut defaults match physical keys on Linux and macOS without duplicates", () => {
      for (const mac of [false, true]) {
        const defaults = shortcutDefaults(mac);
        expect(new Set(Object.values(defaults)).size).toBe(
          Object.keys(defaults).length,
        );
        const event = new window.KeyboardEvent("keydown", {
          code: "KeyT",
          shiftKey: true,
          ctrlKey: !mac,
          metaKey: mac,
        });
        expect(shortcutAction(event, defaults)).toBe("newTab");
        expect(
          shortcutAction(
            new window.KeyboardEvent("keydown", {
              code: "Digit9",
              shiftKey: true,
              ctrlKey: !mac,
              metaKey: mac,
            }),
            defaults,
          ),
        ).toBe("tab9");
        expect(
          shortcutAction(
            new window.KeyboardEvent("keydown", { code: "KeyT" }),
            defaults,
          ),
        ).toBeUndefined();
        expect(
          shortcutAction(
            new window.KeyboardEvent("keydown", {
              code: "KeyT",
              ctrlKey: !mac,
              metaKey: mac,
              shiftKey: true,
              repeat: true,
            }),
            defaults,
          ),
        ).toBeUndefined();
        expect(
          shortcutAction(
            new window.KeyboardEvent("keydown", {
              code: "KeyT",
              ctrlKey: !mac,
              metaKey: mac,
              shiftKey: true,
              isComposing: true,
            }),
            defaults,
          ),
        ).toBeUndefined();
      }
      expect(
        keyChord(
          new window.KeyboardEvent("keydown", {
            code: "ShiftLeft",
            shiftKey: true,
          }),
        ),
      ).toBe("");
      expect(
        keyChord(new window.KeyboardEvent("keydown", { code: "F6" })),
      ).toBe("F6");
      expect(chordLabel("Shift+Meta+KeyT")).toBe("Shift+Cmd+T");
      expect(chordLabel("")).toBe("Unassigned");
    });

    test("tab ordering and close neighbors preserve tab objects and handle boundaries", () => {
      const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
      expect(reorderTabs(items, "a", "c", true)).toEqual([
        items[1],
        items[2],
        items[0],
      ]);
      expect(reorderTabs(items, "c", "a", false)).toEqual([
        items[2],
        items[0],
        items[1],
      ]);
      expect(reorderTabs(items, "missing", "a", false)).toBe(items);
      expect(reorderTabs(items, "a", "a", true)).toBe(items);
      expect(adjacentTab(items, "b")).toBe("c");
      expect(adjacentTab(items, "c")).toBe("b");
      expect(adjacentTab([{ id: "a" }], "a")).toBe("library");
      expect(cycleTab(items, "c", 1)).toBe("library");
      expect(cycleTab(items, "library", -1)).toBe("c");
      expect(cycleTab([], "library", 1)).toBe("sftp");
      expect(cycleTab([], "sftp", 1)).toBe("library");
    });

    test("sidebar counts load before visiting pages and refresh known hosts on entry", async () => {
      workspace.snippets = [
        { id: "status", name: "Status", command: "uptime" },
      ];
      trustedHosts = [
        {
          line: "1",
          host: "alpha.example.com",
          kind: "ssh-ed25519",
          fingerprint: "SHA256:test",
        },
      ];
      await mount();
      const counts = () =>
        [...container.querySelectorAll(".sidebar nav .nav-count")].map(
          (item) => item.textContent,
        );
      expect(container.querySelector("h1")?.textContent).toBe("Hosts");
      expect(counts()).toEqual(["2", "1", "1"]);
      expect(invoke).toHaveBeenCalledWith("known_hosts");
      await click(".sidebar nav button:nth-child(4)");
      expect(container.querySelector("h1")?.textContent).toBe("Snippets");
      expect(
        container.querySelector(".snippet-card")?.textContent,
      ).not.toContain("Run in session");
      expect(container.querySelector(".snippet-card select")).toBeNull();
      expect(counts()).toEqual(["2", "1", "1"]);
      trustedHosts = [];
      await click(".sidebar nav button:nth-child(5)");
      expect(counts()).toEqual(["2", "1"]);
    });

    test("opening a host promotes it in the library and picker without changing its group", async () => {
      workspace.hosts.push(host("Gamma", "production"));
      await mount();
      await openHost(1);
      expect(workspace.hosts.map((item) => item.id)).toEqual([
        "Beta",
        "Alpha",
        "Gamma",
      ]);
      await click('[role="tab"]', "Library");
      const names = () =>
        [...container.querySelectorAll(".host-name")].map(
          (node) => node.textContent,
        );
      expect(names()).toEqual(["Beta", "Alpha", "Gamma"]);
      await click('[aria-label="Open session with Gamma"]');
      expect(workspace.hosts[0]?.groupId).toBe("production");
      await click('[role="tab"]', "Library");
      expect(names()).toEqual(["Gamma", "Alpha", "Beta"]);
      await openHost();
      expect(selectedTab()).toBe("Gamma");
      expect(save).toHaveBeenCalledTimes(2);
    });

    test("the session picker shows system logos and keeps host creation in the library", async () => {
      workspace.hosts = [{ ...host("Alpha"), system: "macOS" }, host("Beta")];
      await mount();
      await click('button[aria-label="New tab"]');
      const dialog = container.querySelector("dialog[open]");
      expect(dialog?.textContent).not.toContain("New host");
      expect(
        dialog?.querySelector('.host-picker-list [aria-label="macOS"] img'),
      ).toBeTruthy();
      expect(
        dialog?.querySelector('.host-picker-list [aria-label="Server"] svg'),
      ).toBeTruthy();
      await input("dialog input", "Beta.example.com");
      expect(
        dialog?.querySelector(".host-picker-list")?.textContent?.trim(),
      ).toBe("Beta");
    });

    test("new tab shortcut searches by group and opens a session with Enter", async () => {
      await mount();
      await key("KeyT", primaryShift);
      expect(container.querySelector("dialog[open]")?.textContent).toContain(
        "Open a session",
      );
      await input("dialog input", "Production");
      expect(
        container.querySelectorAll(".host-picker-list button"),
      ).toHaveLength(1);
      await submit();
      expect(selectedTab()).toBe("Alpha");
      expect(
        container.querySelector('[role="tab"][aria-selected="true"] .tab-title')
          ?.tagName,
      ).toBe("SPAN");
      expect(mounts).toEqual(["session-1"]);
    });

    test("session trust changes refresh the sidebar without navigating away", async () => {
      await mount();
      await openHost();
      trustedHosts = [
        {
          line: "new",
          host: "Alpha.example.com",
          kind: "ssh-ed25519",
          fingerprint: "SHA256:new",
        },
      ];
      await click("button", "Accept test fingerprint");
      expect(selectedTab()).toBe("Alpha");
      expect(
        container.querySelector(".sidebar nav button:nth-child(5) .nav-count")
          ?.textContent,
      ).toBe("1");
      expect(
        container
          .querySelector('button[aria-label="Close Alpha"]')
          ?.classList.contains("icon-button"),
      ).toBe(true);
      expect(
        container
          .querySelector('button[aria-label="New tab"]')
          ?.classList.contains("icon-button"),
      ).toBe(true);
    });

    test("tab shortcuts intercept xterm keys, preserve ordinary input, and close adjacent sessions", async () => {
      await mount();
      await openHost();
      await openHost(1);
      await key("Digit1", primaryShift);
      expect(selectedTab()).toBe("Alpha");
      await key("Digit9", primaryShift);
      expect(selectedTab()).toBe("Beta");
      const terminal = container.querySelector(
        '[data-session="session-2"] textarea',
      );
      expect(terminal).not.toBeNull();
      const shell = mock(() => {});
      terminal?.addEventListener("keydown", shell);
      const ordinary = await key("KeyC", { ctrlKey: true }, terminal ?? window);
      expect(ordinary.defaultPrevented).toBe(false);
      expect(shell).toHaveBeenCalledTimes(1);
      const switching = await key(
        "Tab",
        { ctrlKey: true, shiftKey: true },
        terminal ?? window,
      );
      expect(switching.defaultPrevented).toBe(true);
      expect(shell).toHaveBeenCalledTimes(1);
      expect(selectedTab()).toBe("Alpha");
      expect(
        container
          .querySelector('[data-session="session-1"]')
          ?.getAttribute("data-active"),
      ).toBe("true");
      await key("KeyW", primaryShift);
      expect(selectedTab()).toBe("Beta");
      expect(unmounts).toEqual(["session-1"]);
      await key("KeyW", primaryShift);
      expect(selectedTab()).toBe("Library");
      await key("KeyS", primaryShift);
      expect(container.querySelector("h1")?.textContent).toBe("Snippets");
    });

    test("terminal logouts remove their tabs and keep the selection valid", async () => {
      await mount();
      await openHost();
      await openHost(1);
      await click('[role="tab"]', "SFTP");
      await click('[data-session="session-1"] button', "Report logout");
      expect(selectedTab()).toBe("SFTP");
      expect(unmounts).toEqual(["session-1"]);

      await openHost();
      const logoutButtons = [
        ...container.querySelectorAll<HTMLButtonElement>(".xterm button"),
      ].filter((button) => button.textContent === "Report logout");
      expect(logoutButtons).toHaveLength(2);
      await settle(() => {
        for (const button of logoutButtons.reverse()) button.click();
      });
      expect(selectedTab()).toBe("Library");
      expect(unmounts).toEqual(["session-1", "session-2", "session-3"]);
    });

    const tunnel = {
      id: "tunnel",
      name: "Local tunnel",
      hostId: "Alpha",
      kind: "local" as const,
      bindAddress: "127.0.0.1",
      bindPort: 8080,
      destination: "127.0.0.1",
      destinationPort: 80,
    };
    test("forwarding diagrams show the connection path for each mode", async () => {
      workspace.forwards = [tunnel];
      await mount();
      await click(".sidebar nav button span", "Port forwarding");
      await click('[aria-label="Edit forwarding"]');
      const path = () =>
        [...container.querySelectorAll(".forward-diagram span")].map((node) =>
          node.textContent?.trim(),
        );
      expect(path()).toEqual(["Local port", "SSH host", "Destination"]);
      await click("dialog .segmented button", "Remote");
      expect(path()).toEqual(["Remote port", "This computer", "Destination"]);
      await click("dialog .segmented button", "Dynamic");
      expect(path()).toEqual(["Local SOCKS5", "SSH host", "Destinations"]);
    });

    test("only interactive terminal tabs show the Session tools toggle", async () => {
      workspace.forwards = [tunnel];
      const toggle = 'button[aria-label="Toggle session tools"]';
      await mount();
      expect(container.querySelector(toggle)).toBeNull();

      await click(".sidebar nav button span", "Port forwarding");
      await click("button", "Open tunnel");
      expect(selectedTab()).toBe("Alpha · Tunnel");
      expect(container.querySelector(toggle)).toBeNull();

      await openHost();
      expect(
        container.querySelector(toggle)?.getAttribute("aria-pressed"),
      ).toBe("true");
      await click(toggle);
      expect(container.querySelector(".session-tools")).toBeNull();
      expect(
        container.querySelector(toggle)?.getAttribute("aria-pressed"),
      ).toBe("false");
      await click('[role="tab"]', "SFTP");
      expect(container.querySelector(toggle)).toBeNull();
      await click('[role="tab"]', "Library");
      expect(container.querySelector(toggle)).toBeNull();

      await click('[role="tab"]', "Alpha");
      await click(toggle);
      expect(container.querySelector(".session-tools")).not.toBeNull();
    });

    test("terminal tools and SFTP preserve sessions while freeing Library navigation", async () => {
      workspace.snippets = [
        { id: "snippet", name: "Who am I", command: "whoami" },
      ];
      await mount();
      await openHost();
      expect(container.querySelector<HTMLElement>(".sidebar")?.hidden).toBe(
        true,
      );
      expect(container.querySelector(".session-tools")?.textContent).toContain(
        "Who am I",
      );
      await click(".session-tools button", "Run in terminal");
      expect(invoke).toHaveBeenCalledWith("write_session", {
        id: "session-1",
        data: "whoami\r",
      });
      await click(".session-tools button", "Themes");
      await click(".session-tools button", "Paper");
      expect(workspace.settings.theme).toBe("Paper");
      expect(
        container.querySelector(".app-shell")?.getAttribute("data-theme"),
      ).toBe("Paper");
      await click('[role="tab"]', "SFTP");
      expect(
        container.querySelector('[aria-label="Local files"]')?.textContent,
      ).toContain("notes.txt");
      expect(
        container.querySelector('[aria-label="Remote files"]')?.textContent,
      ).toContain("Connect to a host");
      await click(".sftp-hosts button");
      expect(
        container.querySelector('[aria-label="Remote files"] table'),
      ).not.toBeNull();
      await click('[aria-label="Local files"] td button', "notes.txt");
      await click('[aria-label="Local files"] button', "Upload");
      const transfer = invoke.mock.calls.find(
        ([command]) => command === "sftp_transfer",
      );
      expect(transfer?.[1]).toMatchObject({
        local: "/home/local/notes.txt",
        remote: "/srv/notes.txt",
        upload: true,
      });
      await click('[role="tab"]', "Alpha");
      expect(mounts).toEqual(["session-1"]);
      expect(unmounts).toEqual([]);
      await click('[role="tab"]', "Library");
      expect(container.querySelector<HTMLElement>(".sidebar")?.hidden).toBe(
        false,
      );
    });

    test("arrow keys navigate between fixed navigation and scrollable session tabs", async () => {
      await mount();
      await openHost();
      await openHost(1);
      await click('[role="tab"]', "SFTP");
      const tab = () =>
        container.querySelector('[role="tab"][aria-selected="true"]');
      await key("ArrowRight", {}, tab() ?? window);
      expect(selectedTab()).toBe("Alpha");
      expect(document.activeElement).toBe(tab());
      await key("ArrowLeft", {}, tab() ?? window);
      expect(selectedTab()).toBe("SFTP");
      expect(document.activeElement).toBe(tab());
      await key("End", {}, tab() ?? window);
      expect(selectedTab()).toBe("Beta");
      await key("Home", {}, tab() ?? window);
      expect(selectedTab()).toBe("Library");
      expect(document.activeElement).toBe(tab());
      expect(mounts).toEqual(["session-1", "session-2"]);
      expect(unmounts).toEqual([]);
    });

    test("dragging reorders live sessions without reconnecting or changing the active tab", async () => {
      await mount();
      await openHost();
      await openHost(1);
      const tabs = container.querySelectorAll('[role="tab"][draggable="true"]');
      const transfer = new browser.DataTransfer();
      const drag = (type: string) => {
        const event = new window.Event(type, {
          bubbles: true,
          cancelable: true,
        });
        Object.defineProperties(event, {
          dataTransfer: { value: transfer },
          clientX: { value: 20 },
        });
        return event;
      };
      await settle(() => {
        tabs[0].dispatchEvent(drag("dragstart"));
        tabs[1].dispatchEvent(drag("dragover"));
        tabs[1].dispatchEvent(drag("drop"));
      });
      expect(
        [...container.querySelectorAll('[role="tab"]')].map((tab) =>
          tab.getAttribute("aria-label"),
        ),
      ).toEqual(["Library", "SFTP", "Beta", "Alpha"]);
      expect(selectedTab()).toBe("Beta");
      expect(mounts).toEqual(["session-1", "session-2"]);
      expect(unmounts).toEqual([]);
      await click('button[aria-label="Close Alpha"]');
      expect(selectedTab()).toBe("Beta");
    });

    test("shortcut recording persists overrides, rejects conflicts, and resets defaults", async () => {
      await mount();
      await click(".sidebar button", "Settings");
      await click("button", "Change shortcut for New tab");
      const recorder = container.querySelector(
        '[aria-label="Change shortcut for New tab"]',
      );
      await key("KeyT", { altKey: true }, recorder ?? window);
      expect(workspace.settings.shortcuts?.newTab).toBe("Alt+KeyT");
      await click("button", "Change shortcut for Close active tab");
      await key(
        "KeyT",
        { altKey: true },
        container.querySelector(
          '[aria-label="Change shortcut for Close active tab"]',
        ) ?? window,
      );
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "Already used for New tab",
      );
      expect(workspace.settings.shortcuts?.closeTab).toBeUndefined();
      await key(
        "Escape",
        { key: "Escape" },
        container.querySelector(
          '[aria-label="Change shortcut for Close active tab"]',
        ) ?? window,
      );
      await key("KeyT", primaryShift);
      expect(container.querySelector("dialog")).toBeNull();
      await key("KeyT", { altKey: true });
      expect(container.querySelector("dialog[open]")).not.toBeNull();
      await click('button[aria-label="Close dialog"]');
      if (root) await unmount(root);
      root = undefined;
      await mount();
      await key("KeyT", { altKey: true });
      expect(container.querySelector("dialog[open]")).not.toBeNull();
      await click('button[aria-label="Close dialog"]');
      await click(".sidebar button", "Settings");
      await click("button", "Reset shortcuts");
      expect(workspace.settings.shortcuts).toEqual({});
      await key("KeyT", primaryShift);
      expect(container.querySelector("dialog[open]")).not.toBeNull();
    });

    test("unassigning a shortcut disables it and regular editable fields keep their input", async () => {
      await mount();
      await click(".sidebar button", "Settings");
      await click("button", "Change shortcut for New tab");
      const recorder = container.querySelector(
        '[aria-label="Change shortcut for New tab"]',
      );
      await key("Backspace", { key: "Backspace" }, recorder ?? window);
      expect(workspace.settings.shortcuts?.newTab).toBe("");
      expect(recorder?.textContent).toBe("Unassigned");
      await key("KeyT", primaryShift);
      expect(container.querySelector("dialog")).toBeNull();
      const field = container.querySelector("input");
      const event = await key("KeyS", primaryShift, field ?? window);
      expect(event.defaultPrevented).toBe(false);
      expect(container.querySelector("h1")?.textContent).toBe("Settings");
      const editable = document.createElement("div");
      editable.setAttribute("contenteditable", "");
      container.append(editable);
      await key("KeyS", primaryShift, editable);
      expect(container.querySelector("h1")?.textContent).toBe("Settings");
    });

    test("the host editor lets the native picker handle Escape before dialog cancellation", async () => {
      await mount();
      await click('button[aria-label="Add host to Production"]');
      const option = container.querySelector("dialog select option");
      const dialog = option?.closest("dialog");
      if (!option || !dialog) throw new Error("Missing host editor picker");

      const event = await key("Escape", { key: "Escape" }, option);
      expect(event.defaultPrevented).toBe(false);
      expect(dialog.isConnected).toBe(true);
      await settle(() => {
        dialog.dispatchEvent(new window.Event("cancel", { cancelable: true }));
      });
      expect(dialog.isConnected).toBe(false);
    });

    test("host groups render separately and new hosts inherit the chosen group", async () => {
      await mount();
      expect(container.querySelectorAll(".host-group")).toHaveLength(2);
      await click('button[aria-label="Add host to Production"]');
      expect(
        container.querySelector<HTMLSelectElement>("dialog select")?.value,
      ).toBe("production");
      await key("KeyT", primaryShift);
      expect(container.querySelector("dialog")?.textContent).toContain(
        "Host details",
      );
      await submit();
      expect(
        workspace.hosts.find((host) => host.id === "new-host")?.groupId,
      ).toBe("production");
      await click("button", "New group");
      await input("dialog input", "Staging");
      await submit();
      expect(workspace.groups?.some((group) => group.name === "Staging")).toBe(
        true,
      );
      expect(container.textContent).toContain("No hosts in this group");
      await click('button[aria-label="Rename Production"]');
      await input("dialog input", "Live");
      await submit();
      expect(workspace.hosts.find((host) => host.id === "Alpha")?.groupId).toBe(
        "production",
      );
      await click('button[aria-label="Delete group Live"]');
      expect(container.querySelector("dialog")?.textContent).toContain(
        "Its hosts will remain in Ungrouped",
      );
      await click("dialog button", "Delete");
      expect(workspace.groups?.some((group) => group.id === "production")).toBe(
        false,
      );
      expect(workspace.hosts).toHaveLength(3);
      expect(workspace.hosts.find((host) => host.id === "Alpha")?.groupId).toBe(
        "",
      );
    });
  },
);
