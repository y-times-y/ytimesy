import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("./memory.fn", () => ({}));

const { localMemoryApi, memoryKey, memoryModeKey, readMemorySource } =
	await import("./memory-source");

afterEach(() => vi.unstubAllGlobals());

function desktop(bridge: unknown, stored: string | null = null) {
	vi.stubGlobal("window", {
		ytimesyDesktop: { version: 9999, local: { memory: bridge } },
		localStorage: { getItem: () => stored, setItem: () => undefined },
	});
}

describe("which memory a page shows", () => {
	it("is the cloud's in a browser, and this computer's by default in the desktop app", () => {
		vi.stubGlobal("window", { localStorage: { getItem: () => null } });
		expect(readMemorySource()).toBe("cloud");
		desktop({});
		expect(readMemorySource()).toBe("local");
		desktop({}, "cloud");
		expect(readMemorySource()).toBe("cloud");
	});

	it("keeps the cloud's query keys as they were and puts this computer's under them", () => {
		expect(memoryKey("cloud")).toEqual(["memory"]);
		expect(memoryKey("local")).toEqual(["memory", "local"]);
		expect(memoryModeKey("cloud")).toEqual(["memory-mode"]);
		expect(memoryModeKey("local")).toEqual(["memory-mode", "local"]);
	});
});

describe("this computer's memory api", () => {
	const bridge = {
		read: vi.fn(async () => ({
			enabled: true,
			files: [{ path: "personal/a.md", content: "- x" }],
		})),
		history: vi.fn(async () => []),
		edit: vi.fn(async () => ({ ok: true as const })),
		undo: vi.fn(),
		clear: vi.fn(async () => undefined),
		setEnabled: vi.fn(async () => undefined),
	};
	const api = localMemoryApi(bridge as never);

	it("answers the page's reads in the shape the cloud's server functions do", async () => {
		expect(await api.readMemory()).toEqual({
			available: true,
			mode: "spec",
			files: [{ path: "personal/a.md", content: "- x" }],
		});
		expect(await api.readMode()).toEqual({ available: true, mode: "spec" });
		expect(await api.readDreams()).toBeNull();
		expect(await api.readGraph()).toEqual({ titles: {} });
	});

	it("sends edits, clears and the switch to the app", async () => {
		await api.editMemory({
			data: { op: "delete", ref: { path: "p", line: 1, text: "t" } },
		});
		expect(bridge.edit).toHaveBeenCalledOnce();
		await api.saveMode({ data: { mode: "off" } });
		expect(bridge.setEnabled).toHaveBeenCalledWith(false);
		await api.clearMemory({ data: {} });
		expect(bridge.clear).toHaveBeenCalledOnce();
	});
});
