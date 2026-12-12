import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	clearComputerLists,
	readComputerList,
	saveComputerList,
} from "./computer-list-cache";

const DEVICE = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const list = {
	rows: [{ id: "c1", title: "Fix the config", state: "idle", updatedAt: 5 }],
	groups: [{ name: "app", count: 1 }],
	folders: [{ id: "folder:abc", name: "app" }],
};

/** A browser's localStorage, in memory. */
function memoryStorage(): Storage {
	const map = new Map<string, string>();
	return {
		get length() {
			return map.size;
		},
		key: (index: number) => [...map.keys()][index] ?? null,
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => void map.set(key, value),
		removeItem: (key: string) => void map.delete(key),
		clear: () => map.clear(),
	};
}
beforeEach(() => vi.stubGlobal("window", { localStorage: memoryStorage() }));
afterEach(() => vi.unstubAllGlobals());

describe("the browser's last known list of a computer's chats", () => {
	it("keeps a computer's last list with when it was read, for that computer only", () => {
		saveComputerList(DEVICE, list, 1_000);
		expect(readComputerList(DEVICE)).toEqual({ list, savedAt: 1_000 });
		expect(readComputerList(OTHER)).toBeNull();
	});

	it("keeps the first page only, never a cursor to more", () => {
		const long = {
			...list,
			rows: Array.from({ length: 80 }, (_, k) => ({
				id: `c${k}`,
				title: null,
				state: "idle",
				updatedAt: k,
			})),
			next: "50",
		};
		saveComputerList(DEVICE, long, 1);
		const kept = readComputerList(DEVICE)?.list;
		expect(kept?.rows).toHaveLength(50);
		expect(kept).not.toHaveProperty("next");
	});

	it("ignores what is not a list it wrote (another version, damage)", () => {
		window.localStorage.setItem(
			`ytimesy:computer-list:v1:${DEVICE}`,
			"{not json",
		);
		expect(readComputerList(DEVICE)).toBeNull();
		window.localStorage.setItem(
			`ytimesy:computer-list:v1:${DEVICE}`,
			JSON.stringify({ savedAt: 1, list: { rows: "x" } }),
		);
		expect(readComputerList(DEVICE)).toBeNull();
	});

	it("is gone after sign-out", () => {
		saveComputerList(DEVICE, list, 1);
		saveComputerList(OTHER, list, 1);
		window.localStorage.setItem("unrelated", "kept");
		clearComputerLists();
		expect(readComputerList(DEVICE)).toBeNull();
		expect(readComputerList(OTHER)).toBeNull();
		expect(window.localStorage.getItem("unrelated")).toBe("kept");
	});

	it("goes with the chat cache when a person signs out", async () => {
		saveComputerList(DEVICE, list, 1);
		const { clearChatCache } = await import("#/features/sessions/chat-cache");
		await clearChatCache();
		expect(readComputerList(DEVICE)).toBeNull();
	});

	it("never throws when storage is blocked", () => {
		vi.stubGlobal("window", {
			get localStorage(): Storage {
				throw new Error("blocked");
			},
		});
		expect(() => saveComputerList(DEVICE, list, 1)).not.toThrow();
		expect(readComputerList(DEVICE)).toBeNull();
		expect(() => clearComputerLists()).not.toThrow();
	});
});
