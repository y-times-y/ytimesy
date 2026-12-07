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

	describe("a folder project (no repository)", () => {
		const folderCaps = {
			providers: ["openai"],
			folders: [
				{ name: "Notes", path: "/Users/a/Notes" },
				{ name: "other", path: "/Users/a/other" },
			],
		};
		const folderDeps = (
			extra: { caps?: unknown; here?: boolean; name?: string } = {},
		) => {
			const base = fakes({
				here: extra.here ?? true,
				cloud: null,
				caps: extra.caps ?? folderCaps,
			});
			return {
				...base,
				deps: {
					...(base.deps as object),
					mode: async () => ({
						enabled: true,
						folder: true,
						ySquaredId: null,
						computers: [],
					}),
					repositories: async () => [extra.name ?? "Notes"],
				} as never,
			};
		};

		it("gets its computer's Y² from the allowed folder of its name, and never a cloud Y²", async () => {
			const { deps, ensureComputer, ensureCloud } = folderDeps();
			const set = await projectYSquaredSet("u", "p", { desktop: true }, deps);
			expect(set.ids).toEqual([`y2-${LAPTOP}`]);
			expect(set.cloudId).toBeNull();
			expect(ensureComputer).toHaveBeenCalledWith(
				expect.objectContaining({ deviceId: LAPTOP, folder: "/Users/a/Notes" }),
			);
			expect(ensureCloud).not.toHaveBeenCalled();
		});

		it("lists nothing on the web with no thread on a computer, and still makes no cloud Y²", async () => {
			const { deps, ensureCloud } = folderDeps({ here: false });
			const set = await projectYSquaredSet("u", "p", { desktop: false }, deps);
			expect(set.ids).toEqual([]);
			expect(ensureCloud).not.toHaveBeenCalled();
		});

		it("makes no Y² when no allowed folder has the project's name, or two do", async () => {
			const none = folderDeps({ name: "Missing" });
			await projectYSquaredSet("u", "p", { desktop: true }, none.deps);
			expect(none.ensureComputer).not.toHaveBeenCalled();
			const twice = folderDeps({
				caps: {
					providers: ["openai"],
					folders: [
						{ name: "Notes", path: "/a/Notes" },
						{ name: "Notes", path: "/b/Notes" },
					],
				},
			});
			await projectYSquaredSet("u", "p", { desktop: true }, twice.deps);
			expect(twice.ensureComputer).not.toHaveBeenCalled();
		});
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
