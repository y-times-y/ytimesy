import { describe, expect, it, vi } from "vitest";
import {
	type WorkflowPushDeps,
	type WorkflowPushRequest,
	workflowPushToken,
} from "./workflow-push-permission";

const request: WorkflowPushRequest = {
	userId: "alice",
	projectId: "00000000-0000-4000-8000-000000000001",
	sessionId: "00000000-0000-4000-8000-0000000000aa",
	installationId: 11,
	owner: "acme",
	name: "app",
	branch: "ytimesy/desktop-release",
	defaultBranch: "main",
	workflowPathCount: 1,
};

function deps(overrides: Partial<WorkflowPushDeps> = {}) {
	const base = {
		env: {},
		projectAllows: vi.fn(async () => true),
		branchProtected: vi.fn(async () => false),
		mint: vi.fn(async () => "workflow-token"),
		record: vi.fn(async () => {}),
		log: vi.fn(),
	};
	return { ...base, ...overrides };
}

describe("workflowPushToken", () => {
	it("asks for no workflows permission for an ordinary push", async () => {
		const d = deps();
		expect(
			await workflowPushToken({ ...request, workflowPathCount: 0 }, d),
		).toBeNull();
		expect(d.mint).not.toHaveBeenCalled();
		expect(d.log).not.toHaveBeenCalled();
	});

	it("asks for it for a branch push touching .github/workflows/x.yml, and writes the audit line", async () => {
		const d = deps();
		expect(await workflowPushToken(request, d)).toBe("workflow-token");
		expect(d.mint).toHaveBeenCalledWith(11, "app");
		expect(d.log).toHaveBeenCalledWith("workflow-push.permission-requested", {
			chatId: request.sessionId,
			repo: "acme/app",
			branch: "ytimesy/desktop-release",
			paths: 1,
		});
		expect(d.record).toHaveBeenCalledWith(
			expect.objectContaining({ outcome: "requested", pathCount: 1 }),
		);
	});

	it("refuses it for the default branch", async () => {
		const d = deps();
		expect(
			await workflowPushToken({ ...request, branch: "main" }, d),
		).toBeNull();
		expect(d.mint).not.toHaveBeenCalled();
	});

	it("refuses it for a protected branch, or when protection cannot be read", async () => {
		const protectedBranch = deps({ branchProtected: vi.fn(async () => true) });
		expect(await workflowPushToken(request, protectedBranch)).toBeNull();
		const unknown = deps({
			branchProtected: vi.fn(async () => {
				throw new Error("GitHub down");
			}),
		});
		expect(await workflowPushToken(request, unknown)).toBeNull();
		expect(protectedBranch.mint).not.toHaveBeenCalled();
		expect(unknown.mint).not.toHaveBeenCalled();
	});

	it("keeps today's behaviour when the kill switch or the project setting is off", async () => {
		const flagOff = deps({ env: { YTIMESY_ALLOW_WORKFLOW_PUSH: "0" } });
		expect(await workflowPushToken(request, flagOff)).toBeNull();
		expect(flagOff.mint).not.toHaveBeenCalled();
		const projectOff = deps({ projectAllows: vi.fn(async () => false) });
		expect(await workflowPushToken(request, projectOff)).toBeNull();
		expect(projectOff.mint).not.toHaveBeenCalled();
	});

	it("still pushes when the audit row cannot be written", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const d = deps({
				record: vi.fn(async () => {
					throw new Error("database down");
				}),
			});
			expect(await workflowPushToken(request, d)).toBe("workflow-token");
			expect(d.log).toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
	});
});
