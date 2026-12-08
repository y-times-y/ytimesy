import { describe, expect, it, vi } from "vitest";
import { projectYSquaredSet } from "./y-squared-places";

const caps = {
	providers: ["openai"],
	folders: [{ name: "app", path: "/Users/a/app", repo: "me/app" }],
} as never;
const LAPTOP = "d1";

function fakes(
	input: {
		cloud?: string | null;
		computers?: { id: string; deviceId: string }[];
		cloudThread?: boolean;
		threads?: { deviceId: string; folder: string | null }[];
		here?: boolean;
		caps?: unknown;
	} = {},
) {
	const ensureComputer = vi.fn(
		async (x: { deviceId: string }) => `y2-${x.deviceId}`,
	);
	const ensureCloud = vi.fn(async () => "cloud-new");
	const deps = {
		mode: async () => ({
			enabled: true,
			ySquaredId: input.cloud === undefined ? "cloud" : input.cloud,
			computers: input.computers ?? [],
		}),
		ensureCloud,
		ensureComputer,
		hasCloudThread: async () => input.cloudThread ?? false,
		threadComputers: async () =>
			(input.threads ?? []).map((thread) => ({
				...thread,
				name: "Laptop",
				capabilities: (input.caps ?? caps) as never,
			})),
		desktopComputer: async () =>
			input.here
				? {
						deviceId: LAPTOP,
						name: "Laptop",
						capabilities: (input.caps ?? caps) as never,
					}
				: null,
		lastModel: async () => null,
		repositories: async () => ["me/app"],
	};
	return { deps: deps as never, ensureComputer, ensureCloud };
}

describe("a user whose local work stays on the computer", () => {
	it("makes no computer Y² row for the desktop's computer or a computer with threads", async () => {
		const { deps, ensureComputer } = fakes({
			here: true,
			threads: [{ deviceId: "d2", folder: "/Users/a/app" }],
		});
		const set = await projectYSquaredSet(
			"u",
			"p",
			{ desktop: true, localOnly: true },
			deps,
		);
		expect(ensureComputer).not.toHaveBeenCalled();
		expect(set.computers).toEqual([]);
	});

	it("still lists a computer Y² the server already holds, and the cloud one", async () => {
		const { deps, ensureComputer } = fakes({
			here: true,
			computers: [{ id: "y2-old", deviceId: LAPTOP }],
			cloudThread: true,
		});
		const set = await projectYSquaredSet(
			"u",
			"p",
			{ desktop: true, localOnly: true },
			deps,
		);
		expect(ensureComputer).not.toHaveBeenCalled();
		expect(set.ids).toEqual(["y2-old", "cloud"]);
	});

	it("is unchanged for a user without the mode: the computer's Y² is made", async () => {
		const { deps, ensureComputer } = fakes({ here: true });
		const set = await projectYSquaredSet("u", "p", { desktop: true }, deps);
		expect(ensureComputer).toHaveBeenCalledTimes(1);
		expect(set.computers).toHaveLength(1);
	});
});

describe("which Y²s a project lists", () => {
	it("the web with no thread on a computer: only the cloud Y², as before", async () => {
		const { deps, ensureComputer } = fakes();
		const set = await projectYSquaredSet("u", "p", { desktop: false }, deps);
		expect(set.ids).toEqual(["cloud"]);
		expect(ensureComputer).not.toHaveBeenCalled();
	});

	it("the web lists a computer's Y² after the cloud one once a thread runs on that computer", async () => {
		const { deps, ensureComputer } = fakes({
			threads: [{ deviceId: LAPTOP, folder: "/Users/a/app" }],
		});
		const set = await projectYSquaredSet("u", "p", { desktop: false }, deps);
		expect(set.ids).toEqual(["cloud", `y2-${LAPTOP}`]);
		expect(ensureComputer).toHaveBeenCalledWith(
			expect.objectContaining({
				deviceId: LAPTOP,
				folder: "/Users/a/app",
				modelId: expect.stringMatching(/^local\/openai\//),
			}),
		);
	});

	it("the desktop with a computer: that computer's Y² exists from the start and leads; the cloud one waits for a cloud thread", async () => {
		const { deps, ensureComputer } = fakes({ here: true });
		const set = await projectYSquaredSet("u", "p", { desktop: true }, deps);
		expect(set.ids).toEqual([`y2-${LAPTOP}`]);
		expect(ensureComputer).toHaveBeenCalledWith(
			expect.objectContaining({ folder: "/Users/a/app" }),
		);
		const withCloud = fakes({ here: true, cloudThread: true });
		expect(
			(await projectYSquaredSet("u", "p", { desktop: true }, withCloud.deps))
				.ids,
		).toEqual([`y2-${LAPTOP}`, "cloud"]);
	});

	it("the desktop with no computer paired: only the cloud Y²", async () => {
		const { deps } = fakes();
		expect(
			(await projectYSquaredSet("u", "p", { desktop: true }, deps)).ids,
		).toEqual(["cloud"]);
	});

	it("makes no computer Y² when the project's folder is not on the computer: the cloud one stays", async () => {
		const { deps, ensureComputer } = fakes({
			here: true,
			caps: {
				providers: ["openai"],
				folders: [{ name: "x", path: "/x", repo: "o/x" }],
			},
		});
		const set = await projectYSquaredSet("u", "p", { desktop: true }, deps);
		expect(ensureComputer).not.toHaveBeenCalled();
		expect(set.ids).toEqual(["cloud"]);
	});

	it("reuses a computer's Y² that exists, and makes a missing cloud Y²", async () => {
		const { deps, ensureComputer, ensureCloud } = fakes({
			cloud: null,
			here: true,
			computers: [{ id: "old", deviceId: LAPTOP }],
			cloudThread: true,
		});
		const set = await projectYSquaredSet("u", "p", { desktop: true }, deps);
		expect(set.ids).toEqual(["old", "cloud-new"]);
		expect(ensureComputer).not.toHaveBeenCalled();
		expect(ensureCloud).toHaveBeenCalledTimes(1);
	});

	it("a project with Y² off lists nothing", async () => {
		const { deps } = fakes();
		const off = {
			...(deps as object),
			mode: async () => ({ enabled: false, ySquaredId: null, computers: [] }),
		} as never;
		expect(
			(await projectYSquaredSet("u", "p", { desktop: true }, off)).ids,
		).toEqual([]);
	});
});
