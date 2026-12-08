import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	activeChats,
	localChats,
	localFirstActive,
	localOnlyActive,
	resetLocalFirstActive,
} from "./local-first-active";

type State = { active: boolean; newChats: boolean; localOnly?: boolean };

describe("the page's view of local-only mode", () => {
	beforeEach(() => resetLocalFirstActive());
	afterEach(() => vi.unstubAllGlobals());

	it("is off in a browser, in an older app, and while the app says nothing", async () => {
		expect(localOnlyActive()).toBe(false);
		installBridge({ state: async () => ({ active: true, newChats: true }) });
		expect(localOnlyActive()).toBe(false);
		await settle();
		expect(localFirstActive()).toBe(true);
		expect(localOnlyActive()).toBe(false);
	});

	it("follows the app: on only while the store is in use and the app says local-only", async () => {
		let listener: (state: State) => void = () => undefined;
		installBridge({
			state: async () => ({ active: true, newChats: true, localOnly: true }),
			onState: (next: (state: State) => void) => {
				listener = next;
				return () => undefined;
			},
		});
		expect(localOnlyActive()).toBe(false);
		await settle();
		expect(localOnlyActive()).toBe(true);
		listener({ active: true, newChats: true });
		expect(localOnlyActive()).toBe(false);
		listener({ active: true, newChats: true, localOnly: true });
		expect(localOnlyActive()).toBe(true);
		// The store closed: nothing is local-only for the page.
		listener({ active: false, newChats: false, localOnly: true });
		expect(localOnlyActive()).toBe(false);
	});
});

function installBridge(chats: Record<string, unknown> | undefined) {
	vi.stubGlobal("window", {
		ytimesyDesktop: { version: 1, platform: "darwin", chats },
	});
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the page's view of the local store", () => {
	beforeEach(() => resetLocalFirstActive());
	afterEach(() => vi.unstubAllGlobals());

	it("is off in a browser and with no window", () => {
		expect(localFirstActive()).toBe(false);
		expect(localChats()).toBeNull();
		installBridge(undefined);
		expect(localFirstActive()).toBe(false);
		expect(localChats()).toBeNull();
	});

	it("stays off until the app says on, then follows the app's pushes", async () => {
		let listener: (state: State) => void = () => undefined;
		const chats = {
			state: async () => ({ active: false, newChats: false }),
			onState: (next: (state: State) => void) => {
				listener = next;
				return () => undefined;
			},
		};
		installBridge(chats);
		expect(localChats()).toBeNull();
		await settle();
		expect(localFirstActive()).toBe(false);
		listener({ active: true, newChats: true });
		expect(localFirstActive()).toBe(true);
		expect(localChats()).toBe(chats);
		// The server turned the user off and the store closed: back to the cloud path.
		listener({ active: false, newChats: false });
		expect(localChats()).toBeNull();
	});

	it("takes the app's first answer when it is on already", async () => {
		const chats = {
			state: async () => ({ active: true, newChats: true }),
			onState: () => () => undefined,
		};
		installBridge(chats);
		expect(localFirstActive()).toBe(false);
		await settle();
		expect(localFirstActive()).toBe(true);
	});

	it("treats an older app, which exposes chats only when it is on, as on", () => {
		const chats = {};
		installBridge(chats);
		expect(localChats()).toBe(chats);
	});

	it("stays off when the app cannot answer", async () => {
		installBridge({
			state: async () => {
				throw new Error("gone");
			},
			onState: () => () => undefined,
		});
		await settle();
		expect(localFirstActive()).toBe(false);
	});

	it("activeChats needs both the bridge and the app's yes", () => {
		const chats = {} as never;
		expect(activeChats(chats, true)).toBe(chats);
		expect(activeChats(chats, false)).toBeNull();
		expect(activeChats(undefined, true)).toBeNull();
	});
});
