import { describe, expect, it, vi } from "vitest";
import {
	ec2WorkInProgressRef,
	ownsEc2Machine,
	recreateLostEc2Workspace,
	restoreEc2WorkInProgressOnFreestyle,
	saveEc2WorkInProgress,
} from "./work-in-progress";

const session = {
	id: "e152ca50-28fa-4e9e-a585-a93484c6d4cd",
	userId: "owner",
	projectId: "project",
	providerRef: "ytimesy-ag-e152ca5028fa4e9e",
};

function deps(saved = true) {
	const log: string[] = [];
	return {
		log,
		deps: {
			ec2: {
				checkpoint: vi.fn(async () => ({
					commit: "a".repeat(40) as string | null,
					pushed: true,
				})),
				createWorkspace: vi.fn(
					async (request: { id: string }) => request.id as never,
				),
			},
			repository: vi.fn(async (_s: unknown, contents: "read" | "write") => ({
				fullName: "owner/app",
				branch: "main",
				token: `token-${contents}`,
			})),
			refExists: vi.fn(async () => saved),
			log: (line: string) => log.push(line),
		},
	};
}

describe("saveEc2WorkInProgress", () => {
	it("pushes the work tree to the chat's hidden ref with a write token", async () => {
		const { deps: d, log } = deps();
		expect(await saveEc2WorkInProgress(session, d)).toBe("saved");
		expect(d.repository).toHaveBeenCalledWith(session, "write");
		expect(d.ec2.checkpoint).toHaveBeenCalledWith(session.providerRef, {
			remote: "https://github.com/owner/app.git",
			ref: `refs/ytimesy/wip/${session.id}`,
			token: "token-write",
			message: `ytimesy: work in progress of chat ${session.id}`,
		});
		expect(JSON.parse(log[0] ?? "{}")).toMatchObject({
			event: "ec2.wip_saved",
			outcome: "saved",
		});
	});

	it("never throws: a failed push is logged and the turn ends as before", async () => {
		const { deps: d } = deps();
		d.ec2.checkpoint.mockRejectedValueOnce(new Error("host gone"));
		expect(await saveEc2WorkInProgress(session, d)).toBe("failed");
	});
});

describe("recreateLostEc2Workspace", () => {
	it("makes the workspace again under its id with the saved tree restored", async () => {
		const { deps: d } = deps();
		expect(await recreateLostEc2Workspace(session, d)).toEqual({
			providerRef: session.providerRef,
			restoredWork: true,
		});
		expect(d.ec2.createWorkspace).toHaveBeenCalledWith(
			expect.objectContaining({
				id: session.providerRef,
				checkout: {
					url: "https://github.com/owner/app.git",
					ref: "main",
					token: "token-read",
					wipRef: ec2WorkInProgressRef(session.id),
				},
			}),
		);
	});

	it("checks out the branch alone when nothing was saved (the host would fail on a missing ref)", async () => {
		const { deps: d } = deps(false);
		expect(await recreateLostEc2Workspace(session, d)).toEqual({
			providerRef: session.providerRef,
			restoredWork: false,
		});
		expect(d.ec2.createWorkspace.mock.calls[0]?.[0]).not.toHaveProperty(
			"checkout.wipRef",
		);
	});

	it("throws when no host can take it, so the caller moves the chat to Freestyle", async () => {
		const { deps: d } = deps();
		d.ec2.createWorkspace.mockRejectedValueOnce(new Error("no host has room"));
		await expect(recreateLostEc2Workspace(session, d)).rejects.toThrow(
			"no host has room",
		);
	});
});

describe("restoreEc2WorkInProgressOnFreestyle", () => {
	it("unpacks the saved tree (GitHub's tarball, one top folder) over the Freestyle checkout, with a real shell", async () => {
		const { execFileSync, spawnSync } = await import("node:child_process");
		const { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } =
			await import("node:fs");
		const { join } = await import("node:path");
		const { tmpdir } = await import("node:os");
		const root = mkdtempSync(join(tmpdir(), "wip-restore-"));
		try {
			const source = join(root, "owner-app-abc123");
			mkdirSync(join(source, "src"), { recursive: true });
			writeFileSync(join(source, "notes.txt"), "saved on EC2\n");
			writeFileSync(join(source, "src", "new.ts"), "export {};\n");
			const tarball = execFileSync("tar", [
				"-cz",
				"-C",
				root,
				"owner-app-abc123",
			]);
			const checkout = join(root, "home", "app");
			mkdirSync(checkout, { recursive: true });
			writeFileSync(join(checkout, "notes.txt"), "old\n");
			const files = new Map<string, string>();
			const { deps: d } = deps();
			const restored = await restoreEc2WorkInProgressOnFreestyle(
				session,
				{
					writeTextFile: async (path, text) => {
						files.set(path, text);
						writeFileSync(join(root, "transfer.b64"), text);
					},
					exec: async (command) => {
						const local = command.replaceAll(
							[...files.keys()][0] ?? "",
							join(root, "transfer.b64"),
						);
						const result = spawnSync("bash", ["-c", local], {
							encoding: "utf8",
						});
						return { exitCode: result.status ?? 1, stderr: result.stderr };
					},
				},
				() => checkout,
				{ ...d, tarball: vi.fn(async () => new Uint8Array(tarball)) },
			);
			expect(restored).toBe(true);
			expect(readFileSync(join(checkout, "notes.txt"), "utf8")).toBe(
				"saved on EC2\n",
			);
			expect(readFileSync(join(checkout, "src", "new.ts"), "utf8")).toBe(
				"export {};\n",
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("does nothing when no work was saved, and never throws", async () => {
		const { deps: d } = deps();
		const target = { writeTextFile: vi.fn(), exec: vi.fn() };
		expect(
			await restoreEc2WorkInProgressOnFreestyle(session, target, () => "/x", {
				...d,
				tarball: vi.fn(async () => null),
			}),
		).toBe(false);
		expect(target.writeTextFile).not.toHaveBeenCalled();
		expect(
			await restoreEc2WorkInProgressOnFreestyle(session, target, () => "/x", {
				...d,
				tarball: vi.fn(async () => {
					throw new Error("GitHub down");
				}),
			}),
		).toBe(false);
	});
});

describe("the saved ledger host scaling reads", () => {
	it("is written after a save or an unchanged tree, with the time the save began", async () => {
		const { deps: d } = deps();
		const saved = vi.fn(async (_id: string, _startedAt: Date) => {});
		const before = Date.now();
		await saveEc2WorkInProgress(session, { ...d, saved });
		expect(saved).toHaveBeenCalledTimes(1);
		expect(saved.mock.calls[0]?.[0]).toBe(session.id);
		expect(saved.mock.calls[0]?.[1].getTime()).toBeGreaterThanOrEqual(before);
		d.ec2.checkpoint.mockResolvedValueOnce({ commit: null, pushed: false });
		await saveEc2WorkInProgress(session, { ...d, saved });
		expect(saved).toHaveBeenCalledTimes(2);
	});

	it("is not written when the push fails, and a failing write never fails the save", async () => {
		const { deps: d } = deps();
		const saved = vi.fn(async (_id: string, _startedAt: Date) => {});
		d.ec2.checkpoint.mockRejectedValueOnce(new Error("host gone"));
		expect(await saveEc2WorkInProgress(session, { ...d, saved })).toBe(
			"failed",
		);
		expect(saved).not.toHaveBeenCalled();
		const broken = vi.fn(async (_id: string, _startedAt: Date) => {
			throw new Error("column missing");
		});
		expect(await saveEc2WorkInProgress(session, { ...d, saved: broken })).toBe(
			"saved",
		);
	});
});

describe("ownsEc2Machine", () => {
	it("is true for a chat's own machine, a helper's included, false for its parent's", () => {
		expect(
			ownsEc2Machine(
				"3d6b1373-5d94-4176-800d-b100ec0de8ca",
				"ytimesy-ag-3d6b13735d944176",
			),
		).toBe(true);
		expect(
			ownsEc2Machine(
				"3d6b1373-5d94-4176-800d-b100ec0de8ca",
				"ytimesy-ag-b670310fd4e147fc",
			),
		).toBe(false);
		expect(
			ownsEc2Machine("3d6b1373-5d94-4176-800d-b100ec0de8ca", "other"),
		).toBe(false);
	});
});
