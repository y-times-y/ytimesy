import { beforeEach, expect, test, vi } from "vitest";

const disk = new Map<string, string>();
/** Each background write waits here until the test lets it finish. */
const running: { finish: () => void; fail: () => void }[] = [];

vi.mock("expo-sqlite/kv-store", () => {
	const later = (change: () => void) =>
		new Promise<void>((done, failed) => {
			running.push({
				finish: () => {
					change();
					done();
				},
				fail: () => failed(new Error("database is locked")),
			});
		});
	return {
		default: {
			getItemSync: (key: string) => disk.get(key) ?? null,
			setItemSync: (key: string, text: string) => void disk.set(key, text),
			removeItemSync: (key: string) => disk.delete(key),
			clearSync: () => disk.clear(),
			setItem: (key: string, text: string) =>
				later(() => void disk.set(key, text)),
			removeItem: (key: string) => later(() => void disk.delete(key)),
		},
	};
});

const storage = await import("@/lib/storage");
const tick = () => new Promise((done) => setTimeout(done, 0));
async function finishAll() {
	for (let i = 0; i < 20 && running.length; i++) {
		running.pop()?.finish(); // The newest first: the order nobody promised.
		await tick();
	}
}

beforeEach(async () => {
	await finishAll();
	storage.clearStored();
});

test("fast typing keeps its last letters, whatever order the disk answers in", async () => {
	for (const draft of ["k", "ke", "kep", "kept"])
		storage.writeStored("draft", draft);
	await finishAll();
	expect(disk.get("draft")).toBe('"kept"');
});

test("a write that fails does not take the newer one with it", async () => {
	storage.writeStored("draft", "k");
	storage.writeStored("draft", "kept");
	running.shift()?.fail();
	await tick();
	await finishAll();
	expect(disk.get("draft")).toBe('"kept"');
});

test("a sent message's draft stays gone", async () => {
	storage.writeStored("draft", "kept");
	storage.removeStored("draft");
	expect(storage.readStored("draft")).toBeNull();
	await finishAll();
	expect(disk.has("draft")).toBe(false);
});

test("what waits to be written is read, and a restart waits for it", async () => {
	storage.writeStored("a", 1);
	storage.writeStored("draft", "kept");
	expect(storage.readStored("draft")).toBe("kept");
	let written = false;
	const waiting = storage.finishWriting().then(() => {
		written = true;
	});
	await tick();
	expect(written).toBe(false);
	await finishAll();
	await waiting;
	expect(disk.get("a")).toBe("1");
	expect(disk.get("draft")).toBe('"kept"');
});

test("a disk that never answers does not hold a restart for long", async () => {
	storage.writeStored("draft", "kept");
	await storage.finishWriting(20);
	expect(running).toHaveLength(1);
});

test("signing out leaves nothing to be written later", async () => {
	storage.writeStored("a", 1);
	storage.writeStored("draft", "kept");
	storage.clearStored();
	await finishAll();
	expect([...disk]).toEqual([]);
});
