import { describe, expect, it, vi } from "vitest";
import {
	ec2WorkInProgressRef,
	recreateLostEc2Workspace,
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
