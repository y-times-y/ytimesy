import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readComputerList, saveComputerList } from "./computer-list-cache";
import { computerListQuery } from "./computer-list-query";

const DEVICE = "11111111-1111-4111-8111-111111111111";
const saved = {
	rows: [{ id: "c1", title: "From last visit", state: "idle", updatedAt: 1 }],
	groups: [],
	folders: [],
};
const fresh = {
	rows: [{ id: "c2", title: "Read just now", state: "idle", updatedAt: 2 }],
	groups: [],
	folders: [{ id: "folder:x", name: "app" }],
};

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

describe("a computer's list as the page reads it", () => {
	it("shows the last known list at once, reads the computer in the background, and keeps what it read", async () => {
		saveComputerList(DEVICE, saved, Date.now() - 60_000);
		const list = vi.fn(async () => fresh);
		const client = new QueryClient();
		const observer = new QueryObserver(
			client,
			computerListQuery(DEVICE, { enabled: true, list }),
		);
		const seen: unknown[] = [];
		const stop = observer.subscribe((result) => seen.push(result.data));
		expect(observer.getCurrentResult().data).toEqual(saved);
		await vi.waitFor(() => expect(seen.at(-1)).toEqual(fresh));
		expect(list).toHaveBeenCalledWith(DEVICE, { limit: 50 });
		expect(readComputerList(DEVICE)?.list).toEqual(fresh);
		stop();
	});

	it("lets a reader that only needs the folders read the computer less often", async () => {
		const list = vi.fn(async () => fresh);
		const client = new QueryClient();
		const query = (staleTime?: number) =>
			computerListQuery(DEVICE, {
				enabled: true,
				list,
				...(staleTime ? { staleTime } : {}),
			});
		// Read half a minute ago.
		client.setQueryData(query().queryKey, fresh, {
			updatedAt: Date.now() - 30_000,
		});
		const folders = new QueryObserver(client, query(60_000));
		const stopFolders = folders.subscribe(() => undefined);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(list).not.toHaveBeenCalled();
		const section = new QueryObserver(client, query());
		const stopSection = section.subscribe(() => undefined);
		await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(1));
		stopFolders();
		stopSection();
	});

	it("shows nothing kept for a computer that is off or does not allow reads", () => {
		saveComputerList(DEVICE, saved, 1);
		const observer = new QueryObserver(
			new QueryClient(),
			computerListQuery(DEVICE, { enabled: false, list: async () => fresh }),
		);
		expect(observer.getCurrentResult().data).toBeUndefined();
	});

	it("reads the computer first when nothing is kept, and keeps nothing it could not read", async () => {
		const client = new QueryClient();
		const failing = computerListQuery(DEVICE, {
			enabled: true,
			list: async () => {
				throw new Error("computer-off");
			},
		});
		await expect(client.fetchQuery(failing)).rejects.toThrow("computer-off");
		expect(readComputerList(DEVICE)).toBeNull();
	});
});
