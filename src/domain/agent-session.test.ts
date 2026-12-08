import { describe, expect, it } from "vitest";
import {
	agentSessionMachineSlug,
	agentSessionSlugGeneration,
	chatsFromAgentSessions,
	copiedAgentMachineRef,
	copiedSessionScratchResetCommand,
	copiedSessionScratchResetCommands,
	nextAgentSessionMachineSlug,
	pinnedYSquared,
	projectEnvironmentSnapshotSlug,
	sessionMachinePlan,
	sessionMachineRefsToDestroy,
	shouldResealProjectSnapshotAfterCopyFailure,
	workspaceCopyCapacityRetryDelaysMs,
} from "./agent-session";

it("marks a project's Y² chat and lists it first, keeping the others' order", () => {
	const chats = [{ id: "a" }, { id: "y2" }, { id: "b" }];
	expect(pinnedYSquared(chats, "y2")).toEqual([
		{ id: "y2", role: "y2", unused: false },
		{ id: "a" },
		{ id: "b" },
	]);
	expect(pinnedYSquared(chats, null)).toBe(chats);
	expect(pinnedYSquared(chats, "gone")).toBe(chats);
	expect(pinnedYSquared(chats, ["y2"])).toEqual(pinnedYSquared(chats, "y2"));
});

describe("a project's Super agents in its list", () => {
	it("marks each listed Y² and lists them first in the order given", () => {
		const chats = [{ id: "a" }, { id: "cloud" }, { id: "mac" }, { id: "b" }];
		expect(pinnedYSquared(chats, ["mac", "cloud"])).toEqual([
			{ id: "mac", role: "y2", unused: false },
			{ id: "cloud", role: "y2", unused: false },
			{ id: "a" },
			{ id: "b" },
		]);
	});
	it("drops a Y² that is not listed (a hidden one is never a plain thread)", () => {
		const chats = [
			{ id: "a" },
			{ id: "cloud", chatRole: "y2" as const },
			{ id: "mac", chatRole: "y2" as const },
		];
		expect(pinnedYSquared(chats, ["mac"]).map((chat) => chat.id)).toEqual([
			"mac",
			"a",
		]);
		expect(pinnedYSquared(chats, []).map((chat) => chat.id)).toEqual(["a"]);
		expect(pinnedYSquared(chats, null).map((chat) => chat.id)).toEqual(["a"]);
	});
	it("carries the role and the computer through the list", () => {
		const [y2, thread] = chatsFromAgentSessions([
			{
				id: "y",
				title: "Y²",
				chatRole: "y2",
				deviceId: "d1",
				computerName: "Het's Mac",
			},
			{ id: "t", title: "t", deviceId: "d1" },
		]);
		expect(y2).toMatchObject({
			chatRole: "y2",
			deviceId: "d1",
			computerName: "Het's Mac",
		});
		expect(thread).toMatchObject({ deviceId: "d1" });
		expect(thread).not.toHaveProperty("chatRole");
	});
});

describe("chatsFromAgentSessions branches", () => {
	it("lists the composer's branch so the chat's first paint shows it", () => {
		const [picked, working, none] = chatsFromAgentSessions([
			{
				id: "a",
				title: "a",
				selectedBranch: "release",
				workingBranch: "ytimesy/a",
			},
			{ id: "b", title: "b", workingBranch: "ytimesy/b" },
			{ id: "c", title: "c" },
		]);
		expect(picked).toMatchObject({
			selectedBranch: "release",
			workingBranch: "ytimesy/a",
		});
		expect(working).toMatchObject({ selectedBranch: "ytimesy/b" });
		expect(none).not.toHaveProperty("selectedBranch");
	});
});

describe("sessionMachinePlan", () => {
	it("resumes a session that already has its own VM", () => {
		expect(
			sessionMachinePlan({
				sessionProviderRef: "vm-session",
				templateSnapshotId: "sh-template",
				templateProviderRef: "vm-template",
			}),
		).toEqual({ kind: "resume", providerRef: "vm-session" });
	});

	it("copies from the project snapshot for a new session", () => {
		expect(
			sessionMachinePlan({
				sessionProviderRef: null,
				templateSnapshotId: "sh-template",
				templateProviderRef: "vm-template",
			}),
		).toEqual({ kind: "copy-snapshot", snapshotId: "sh-template" });
	});

	it("copies from the snapshot when the unused template VM is gone", () => {
		expect(
			sessionMachinePlan({
				sessionProviderRef: null,
				templateSnapshotId: "sh-template",
				templateProviderRef: null,
			}),
		).toEqual({ kind: "copy-snapshot", snapshotId: "sh-template" });
	});

	it("seals the template before the first agent instead of attaching it", () => {
		expect(
			sessionMachinePlan({
				sessionProviderRef: null,
				templateSnapshotId: null,
				templateProviderRef: "vm-template",
			}),
		).toEqual({ kind: "needs-snapshot", providerRef: "vm-template" });
	});

	it("boots a fresh machine instead of waiting for the project's first template", () => {
		expect(
			sessionMachinePlan({
				sessionProviderRef: null,
				templateSnapshotId: null,
				templateProviderRef: null,
			}),
		).toEqual({ kind: "boot-fresh" });
	});
});

describe("shouldResealProjectSnapshotAfterCopyFailure", () => {
	it("reseals when Freestyle dropped the snapshot, not when the VM cap is full", () => {
		expect(
			shouldResealProjectSnapshotAfterCopyFailure("Snapshot sh-old not found"),
		).toBe(true);
		expect(
			shouldResealProjectSnapshotAfterCopyFailure(
				"snapshot expired after auto-delete",
			),
		).toBe(true);
		expect(
			shouldResealProjectSnapshotAfterCopyFailure(
				"LIMIT_EXCEEDED: limit of 5 VMs",
			),
		).toBe(false);
		expect(
			shouldResealProjectSnapshotAfterCopyFailure(
				"This Freestyle plan is at its VM limit. Delete an unused agent session or raise the quota before starting another. Pausing a VM does not free a slot.",
			),
		).toBe(false);
	});
});

describe("workspaceCopyCapacityRetryDelaysMs", () => {
	it("retries a stale VM cap and does not retry other copy failures", () => {
		expect(
			workspaceCopyCapacityRetryDelaysMs("LIMIT_EXCEEDED: limit of 5 VMs"),
		).toEqual([4_000, 8_000, 16_000]);
		expect(
			workspaceCopyCapacityRetryDelaysMs(
				"This Freestyle plan is at its VM limit. Delete an unused agent session or raise the quota before starting another. Pausing a VM does not free a slot.",
			),
		).toEqual([4_000, 8_000, 16_000]);
		expect(
			workspaceCopyCapacityRetryDelaysMs("Snapshot sh-old not found"),
		).toEqual([]);
	});
});

describe("agent session names", () => {
	it("keeps Freestyle slugs short and stable", () => {
		expect(
			projectEnvironmentSnapshotSlug("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"),
		).toBe("ytimesy-pe-aaaaaaaabbbbcccc");
		expect(
			agentSessionMachineSlug("11111111-2222-3333-4444-555555555555"),
		).toBe("ytimesy-ag-1111111122223333");
	});

	it("lists saved sessions as sidebar chats", () => {
		expect(
			chatsFromAgentSessions([
				{ id: "s1", title: "fix login" },
				{ id: "s2", title: "add snapshot copy" },
			]),
		).toEqual([
			{
				id: "s1",
				title: "fix login",
				turnStatus: "idle",
				listedModelId: null,
				harnessId: null,
				updatedAt: null,
				workspaceId: null,
			},
			{
				id: "s2",
				title: "add snapshot copy",
				turnStatus: "idle",
				listedModelId: null,
				harnessId: null,
				updatedAt: null,
				workspaceId: null,
			},
		]);
	});

	it("keeps a running turn on the sidebar row", () => {
		expect(
			chatsFromAgentSessions([
				{ id: "s1", title: "fix login", turnStatus: "running" },
			]),
		).toEqual([
			{
				id: "s1",
				title: "fix login",
				turnStatus: "running",
				listedModelId: null,
				harnessId: null,
				updatedAt: null,
				workspaceId: null,
			},
		]);
	});

	it("keeps the last listed model on the sidebar row", () => {
		expect(
			chatsFromAgentSessions([
				{
					id: "s1",
					title: "fix login",
					listedModelId: "opencode/big-pickle",
					harness: "api",
				},
			]),
		).toEqual([
			{
				id: "s1",
				title: "fix login",
				turnStatus: "idle",
				listedModelId: "opencode/big-pickle",
				harnessId: "api",
				updatedAt: null,
				workspaceId: null,
			},
		]);
	});

	it("hides child sessions from the sidebar", () => {
		expect(
			chatsFromAgentSessions([
				{ id: "s1", title: "fix login", parentSessionId: null },
				{ id: "child", title: "Child task", parentSessionId: "s1" },
			]),
		).toEqual([
			{
				id: "s1",
				title: "fix login",
				turnStatus: "idle",
				listedModelId: null,
				harnessId: null,
				updatedAt: null,
				workspaceId: null,
			},
		]);
	});
});

describe("copiedSessionScratchResetCommands", () => {
	it("clears harness leftovers with one direct rm so Freestyle exec does not need a shell", () => {
		const [reset] = copiedSessionScratchResetCommands();
		expect(reset).toBe(copiedSessionScratchResetCommand());
		expect(reset.startsWith("rm -rf ")).toBe(true);
		expect(reset).toContain("/tmp/ytimesy-opencode-status.json");
		expect(reset).toContain("/tmp/ytimesy-claude-auth-status.json");
		expect(reset).toContain("/tmp/ytimesy-auth-status.json");
		expect(reset).toContain("/home/ubuntu/.local/share/opencode/opencode.db");
		expect(reset).toContain("/home/ubuntu/.codex/sessions");
		expect(reset.includes("bash")).toBe(false);
	});
});

describe("sessionMachineRefsToDestroy", () => {
	it("never deletes the project environment VM", () => {
		expect(
			sessionMachineRefsToDestroy({
				sessionProviderRef: "vm-template",
				childProviderRefs: ["vm-side", "vm-template"],
				templateProviderRef: "vm-template",
			}),
		).toEqual(["vm-side"]);
	});

	it("deletes the agent copy and its child copies", () => {
		expect(
			sessionMachineRefsToDestroy({
				sessionProviderRef: "vm-a",
				childProviderRefs: ["vm-b"],
				templateProviderRef: "vm-template",
			}),
		).toEqual(["vm-a", "vm-b"]);
	});

	it("destroys nothing when the chat still shares the template VM", () => {
		expect(
			sessionMachineRefsToDestroy({
				sessionProviderRef: "vm-template",
				templateProviderRef: "vm-template",
			}),
		).toEqual([]);
	});
});

describe("copiedAgentMachineRef", () => {
	it("returns the session copy and never the unused template", () => {
		expect(
			copiedAgentMachineRef({
				sessionProviderRef: "vm-a",
				templateProviderRef: "vm-template",
			}),
		).toBe("vm-a");
		expect(
			copiedAgentMachineRef({
				sessionProviderRef: "vm-template",
				templateProviderRef: "vm-template",
			}),
		).toBeNull();
		expect(
			copiedAgentMachineRef({
				sessionProviderRef: null,
				templateProviderRef: "vm-template",
			}),
		).toBeNull();
	});
});

describe("replacement machine slugs", () => {
	const id = "11111111-2222-3333-4444-555555555555";
	const base = "ytimesy-ag-1111111122223333";
	it("keeps the first machine's slug and suffixes later generations", () => {
		expect(agentSessionMachineSlug(id)).toBe(base);
		expect(agentSessionMachineSlug(id, 1)).toBe(base);
		expect(agentSessionMachineSlug(id, 2)).toBe(`${base}-r2`);
		expect(agentSessionMachineSlug(id, 10)).toBe(`${base}-r10`);
	});
	it("chooses the generation after the machine being replaced", () => {
		expect(nextAgentSessionMachineSlug(id, base)).toBe(`${base}-r2`);
		expect(nextAgentSessionMachineSlug(id, `${base}-r2`)).toBe(`${base}-r3`);
		expect(nextAgentSessionMachineSlug(id, null)).toBe(`${base}-r2`);
		expect(nextAgentSessionMachineSlug(id, "ytimesy-ag-ffffffffffffffff")).toBe(
			`${base}-r2`,
		);
	});
	it("reads a generation only from this chat's own slugs", () => {
		expect(agentSessionSlugGeneration(id, base)).toBe(1);
		expect(agentSessionSlugGeneration(id, `${base}-r7`)).toBe(7);
		expect(agentSessionSlugGeneration(id, `${base}-r1`)).toBeNull();
		expect(agentSessionSlugGeneration(id, `${base}-rx`)).toBeNull();
		expect(
			agentSessionSlugGeneration(id, "ytimesy-ag-ffffffffffffffff-r2"),
		).toBeNull();
	});
});

describe("the place a listed chat runs", () => {
	it("is passed on, so a moved chat stops reading as a computer chat", () => {
		const [chat] = chatsFromAgentSessions([
			{
				id: "c",
				title: "t",
				turnStatus: "idle",
				executionPlace: "cloud",
			} as never,
		]);
		expect(chat).toMatchObject({ executionPlace: "cloud" });
	});
});
