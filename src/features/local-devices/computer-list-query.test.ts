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
		expect(list).toHaveBeenCalledWith(DEVICE, { limit: 100 });
		expect(readComputerList(DEVICE)?.list).toEqual(fresh);
		stop();
	});

	it("reads the computer again at once after a reload, however recently the kept list was saved (a chat running there shows Working, not the saved state)", async () => {
		saveComputerList(DEVICE, saved, Date.now() - 1_000);
		const list = vi.fn(async () => fresh);
		const observer = new QueryObserver(
			new QueryClient(),
			computerListQuery(DEVICE, { enabled: true, list }),
		);
		const stop = observer.subscribe(() => undefined);
		expect(observer.getCurrentResult().data).toEqual(saved);
		await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(1));
		stop();
	});

	it("reads every page of a long list (303 chats), and says it goes on past five pages", async () => {
		const rows = (from: number, count: number) =>
			Array.from({ length: count }, (_, k) => ({
				id: `c${from + k}`,
				title: null,
				state: "idle",
				updatedAt: 1_000 - from - k,
			}));
		const pages = (total: number) =>
			vi.fn(
				async (_device: string, args: { limit: number; cursor?: string }) => {
					const from = Number(args.cursor ?? 0);
					const end = Math.min(from + args.limit, total);
					return {
						rows: rows(from, end - from),
						groups: [],
						folders: [],
						...(end < total ? { next: String(end) } : {}),
					};
				},
			);
		const short = pages(303);
		const read = await new QueryClient().fetchQuery(
			computerListQuery(DEVICE, { enabled: true, list: short }),
		);
		expect(read.rows).toHaveLength(303);
		expect(read.next).toBeUndefined();
		expect(short).toHaveBeenCalledTimes(4);
		expect(readComputerList(DEVICE)?.list.rows).toHaveLength(303);
		window.localStorage.clear();
		const long = pages(900);
		const more = await new QueryClient().fetchQuery(
			computerListQuery(DEVICE, { enabled: true, list: long }),
		);
		expect(more.rows).toHaveLength(500);
		expect(more.next).toBe("500");
		expect(long).toHaveBeenCalledTimes(5);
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
