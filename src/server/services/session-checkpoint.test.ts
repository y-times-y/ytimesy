import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { WorkspaceId } from "#/domain/ids";
import { CheckpointBaseMissing } from "../adapters/checkpoints/guest";
import {
	captureSessionCheckpoint,
	currentSavedWork,
	restoreSessionWorkspace,
} from "./session-checkpoint";
import type { WorkspaceMachines } from "./workspace-machines";

const mocks = vi.hoisted(() => ({
	session: vi.fn(),
	fingerprint: vi.fn(),
	project: vi.fn(),
	previous: vi.fn(),
	capture: vi.fn(),
	restore: vi.fn(),
	receive: vi.fn(async () => "updated"),
	download: vi.fn(),
	upload: vi.fn(),
	save: vi.fn(),
	remove: vi.fn(),
	confirm: vi.fn(),
	recordFailure: vi.fn(),
	clearFailure: vi.fn(),
	released: vi.fn(async () => undefined),
}));
vi.mock("../adapters/archive", () => ({ markMachineReleased: mocks.released }));
vi.mock("../adapters/agent-sessions", () => ({
	agentSessionMetadataForOwner: mocks.session,
	agentSessionItemsFingerprint: mocks.fingerprint,
}));
vi.mock("../adapters/projects", () => ({ projectForOwner: mocks.project }));
vi.mock("../adapters/checkpoints/guest", async (original) => ({
	...(await original<typeof import("../adapters/checkpoints/guest")>()),
	exportGuestCheckpoint: mocks.capture,
	restoreGuestCheckpoint: mocks.restore,
}));
vi.mock("../adapters/github/git-broker", () => ({
	receiveBrokeredRepository: mocks.receive,
}));
vi.mock("../adapters/checkpoints/records", async (original) => ({
	...(await original<typeof import("../adapters/checkpoints/records")>()),
	checkpointForSession: mocks.previous,
	saveSessionCheckpoint: mocks.save,
	confirmUnchangedCheckpoint: mocks.confirm,
	recordCheckpointFailure: mocks.recordFailure,
	clearCheckpointFailure: mocks.clearFailure,
}));
vi.mock("../adapters/checkpoints/storage", () => ({
	downloadCheckpoint: mocks.download,
	uploadCheckpoint: mocks.upload,
	removeCheckpoint: mocks.remove,
}));

const unsupported = async () => {
	throw new Error("Unexpected machine operation");
};
const machines: WorkspaceMachines = {
	createProofWorkspace: unsupported,
	snapshotAuthenticatedWorkspace: unsupported,
	destroySnapshot: unsupported,
	exec: unsupported,
	writeTextFile: unsupported,
	readTextFile: unsupported,
	destroy: unsupported,
	ensureRunning: vi.fn(async (id) => id),
	isRunning: unsupported,
	exposeHttp: unsupported,
	destroyOrphans: unsupported,
	snapshotEnvironment: unsupported,
	provisionSession: unsupported,
};
const session = {
	id: "chat",
	userId: "owner",
	projectId: "project",
	providerRef: "vm",
	turnStatus: "completed",
	taskPlacement: "fresh",
	items: [],
};
const fingerprint = "transcript-fingerprint";
beforeEach(() => {
	vi.clearAllMocks();
	mocks.session.mockResolvedValue(session);
	mocks.fingerprint.mockResolvedValue("transcript-fingerprint");
	mocks.project.mockResolvedValue({
		id: "project",
		fullName: "owner/repo",
		branch: "main",
		installationId: 7,
	});
	mocks.previous.mockResolvedValue({
		object_path: "old",
		executor_id: "vm",
		runner_id: null,
		turn_fingerprint: fingerprint,
		workspace_sha256: createHash("sha256").update("before").digest("hex"),
	});
	mocks.download.mockResolvedValue(
		JSON.stringify({ workspace: "before", native: null }),
	);
	mocks.capture.mockResolvedValue({ payload: "after", complete: true });
	mocks.upload.mockResolvedValue("new");
	mocks.recordFailure.mockResolvedValue(undefined);
	mocks.clearFailure.mockResolvedValue(undefined);
});

it("captures terminal edits even when the transcript fingerprint is unchanged", async () => {
	await captureSessionCheckpoint(machines, "owner", "chat");
	expect(machines.ensureRunning).toHaveBeenCalledWith(WorkspaceId("vm"));
	expect(mocks.capture).toHaveBeenCalled();
	expect(mocks.upload).toHaveBeenCalledWith(
		"owner",
		"chat",
		expect.any(String),
		JSON.stringify({ workspace: "after", native: null }),
	);
	expect(mocks.save).toHaveBeenCalledWith(
		expect.objectContaining({
			workspaceSha256: createHash("sha256").update("after").digest("hex"),
		}),
	);
	expect(mocks.remove).toHaveBeenCalledWith("old");
	// The previous object is never downloaded just to compare workspaces.
	expect(mocks.download).not.toHaveBeenCalled();
});

it("captures an EC2 chat's repository where its host cloned it (/workspace)", async () => {
	mocks.session.mockResolvedValue({ ...session, machineProvider: "ec2" });
	await captureSessionCheckpoint(machines, "owner", "chat");
	expect(mocks.capture).toHaveBeenCalledWith(
		expect.anything(),
		["/workspace"],
		null,
		expect.any(String),
		// Only a Freestyle machine's home folder is looked at.
		{ baseBranches: { "/workspace": "main" } },
	);
	mocks.session.mockResolvedValue(session);
	mocks.capture.mockClear();
	await captureSessionCheckpoint(machines, "owner", "chat");
	expect(mocks.capture).toHaveBeenCalledWith(
		expect.anything(),
		["/home/ubuntu/repo"],
		null,
		expect.any(String),
		{ baseBranches: { "/home/ubuntu/repo": "main" }, home: "/home/ubuntu" },
	);
});

it("deduplicates storage only after comparing a fresh capture", async () => {
	mocks.capture.mockResolvedValue({ payload: "before", complete: true });
	await captureSessionCheckpoint(machines, "owner", "chat");
	expect(mocks.capture).toHaveBeenCalled();
	expect(mocks.confirm).toHaveBeenCalledWith("owner", "chat", fingerprint);
	expect(mocks.upload).not.toHaveBeenCalled();
	expect(mocks.download).not.toHaveBeenCalled();
});

it("downloads the previous checkpoint only to retain legacy runner state", async () => {
	mocks.previous.mockResolvedValue({
		object_path: "old",
		executor_id: "vm",
		runner_id: "legacy-runner",
		turn_fingerprint: fingerprint,
		workspace_sha256: null,
	});
	mocks.download.mockResolvedValue(
		JSON.stringify({ workspace: "before", native: { thread: "t" } }),
	);
	await captureSessionCheckpoint(machines, "owner", "chat");
	expect(mocks.download).toHaveBeenCalledWith("owner", "chat", "old");
	expect(mocks.upload).toHaveBeenCalledWith(
		"owner",
		"chat",
		expect.any(String),
		JSON.stringify({ workspace: "after", native: { thread: "t" } }),
	);
});

it("does not confirm or replace a checkpoint when capture fails", async () => {
	mocks.capture.mockRejectedValue(new Error("Capture failed"));
	await expect(
		captureSessionCheckpoint(machines, "owner", "chat"),
	).rejects.toThrow("Capture failed");
	expect(mocks.confirm).not.toHaveBeenCalled();
	expect(mocks.remove).not.toHaveBeenCalled();
});

it("refuses to save if the transcript changed during capture, comparing fingerprints computed in the database", async () => {
	mocks.fingerprint
		.mockResolvedValueOnce("before")
		.mockResolvedValueOnce("after");
	await expect(
		captureSessionCheckpoint(machines, "owner", "chat"),
	).rejects.toThrow("advanced");
	expect(mocks.upload).not.toHaveBeenCalled();
});

it("refuses to save if the workspace identity changed during capture", async () => {
	mocks.session
		.mockResolvedValueOnce(session)
		.mockResolvedValueOnce({ ...session, providerRef: "replacement" });
	await expect(
		captureSessionCheckpoint(machines, "owner", "chat"),
	).rejects.toThrow("advanced");
	expect(mocks.upload).not.toHaveBeenCalled();
	expect(mocks.recordFailure).toHaveBeenCalledWith("chat", "advanced", false);
});

it("records the failing stage so the backstop backs off instead of waking the VM every minute", async () => {
	mocks.capture.mockRejectedValue(new Error("Checkpoint exceeds safety limit"));
	await expect(
		captureSessionCheckpoint(machines, "owner", "chat"),
	).rejects.toThrow("safety limit");
	expect(mocks.recordFailure).toHaveBeenCalledWith("chat", "export", false);
	expect(mocks.clearFailure).not.toHaveBeenCalled();
});

it("logs a wake failure's redacted cause with its stage", async () => {
	const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.mocked(machines.ensureRunning).mockRejectedValueOnce(
		Object.assign(
			new Error("VM vm did not wake: Authorization: Bearer abcdefgh12345678"),
			{ name: "WorkspaceStartError" },
		),
	);
	await expect(
		captureSessionCheckpoint(machines, "owner", "chat"),
	).rejects.toThrow("did not wake");
	expect(mocks.recordFailure).toHaveBeenCalledWith("chat", "wake", false);
	expect(warn).toHaveBeenCalledWith("Session checkpoint failed", {
		stage: "wake",
		sessionId: "chat",
		cause: "WorkspaceStartError: VM vm did not wake: Authorization: [redacted]",
	});
	warn.mockRestore();
});

it("records an upload failure at its stage", async () => {
	mocks.upload.mockRejectedValue(new Error("storage unavailable"));
	await expect(
		captureSessionCheckpoint(machines, "owner", "chat"),
	).rejects.toThrow("storage unavailable");
	expect(mocks.recordFailure).toHaveBeenCalledWith("chat", "upload", false);
});

it("clears a recorded failure once a capture succeeds", async () => {
	await captureSessionCheckpoint(machines, "owner", "chat");
	expect(mocks.clearFailure).toHaveBeenCalledWith("chat");
	expect(mocks.recordFailure).not.toHaveBeenCalled();
});

it("does not wake the machine when the project is gone", async () => {
	mocks.project.mockResolvedValue(null);
	await captureSessionCheckpoint(machines, "owner", "chat");
	expect(machines.ensureRunning).not.toHaveBeenCalled();
});

it("stops trying for a chat whose machine was deleted, until a turn gives it a new one", async () => {
	vi.mocked(machines.ensureRunning).mockRejectedValueOnce(
		Object.assign(new Error("404 NOT_FOUND /v5/vms/vm-1: not found: vm vm-1"), {
			name: "FreestyleApiError",
		}),
	);
	await captureSessionCheckpoint(machines, "owner", "chat");
	expect(mocks.released).toHaveBeenCalledWith("owner", "chat");
	expect(mocks.recordFailure).not.toHaveBeenCalled();
});

it("waits a day after a workspace too large to checkpoint", async () => {
	mocks.capture.mockRejectedValue(
		Object.assign(new Error("The workspace is too large to checkpoint."), {
			name: "CheckpointTooLarge",
		}),
	);
	await expect(
		captureSessionCheckpoint(machines, "owner", "chat"),
	).rejects.toThrow("too large");
	expect(mocks.recordFailure).toHaveBeenCalledWith("chat", "export", true);
});

it("pauses a VM it woke for the capture again, once the capture is done", async () => {
	const order: string[] = [];
	const pauseAgain = vi.fn(async () => {
		order.push("pause");
	});
	mocks.save.mockImplementation(async () => {
		order.push("save");
	});
	await captureSessionCheckpoint(
		{ ...machines, isRunning: vi.fn(async () => false) },
		"owner",
		"chat",
		undefined,
		{ pauseAgain },
	);
	expect(pauseAgain).toHaveBeenCalledExactlyOnceWith(WorkspaceId("vm"));
	expect(order).toEqual(["save", "pause"]);
});

it("leaves a VM that was already running as it is", async () => {
	const pauseAgain = vi.fn(async () => undefined);
	await captureSessionCheckpoint(
		{ ...machines, isRunning: vi.fn(async () => true) },
		"owner",
		"chat",
		undefined,
		{ pauseAgain },
	);
	expect(pauseAgain).not.toHaveBeenCalled();
});

it("pauses a woken VM again when the capture fails, and a failed pause changes nothing", async () => {
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	mocks.capture.mockRejectedValueOnce(new Error("export failed"));
	const pauseAgain = vi.fn(async () => {
		throw new Error("pause refused");
	});
	await expect(
		captureSessionCheckpoint(
			{ ...machines, isRunning: vi.fn(async () => false) },
			"owner",
			"chat",
			undefined,
			{ pauseAgain },
		),
	).rejects.toThrow("export failed");
	expect(pauseAgain).toHaveBeenCalledOnce();
	expect(mocks.recordFailure).toHaveBeenCalledWith("chat", "export", false);
});

it("stops trying a chat whose EC2 machine no longer exists", async () => {
	mocks.session.mockResolvedValue({ ...session, machineProvider: "ec2" });
	const ensureRunning = vi.fn(async () => {
		throw new Error("EC2 workspace not found (resume): ytimesy-ag-1111");
	});
	await captureSessionCheckpoint(
		{ ...machines, ensureRunning },
		"owner",
		"chat",
	);
	expect(mocks.released).toHaveBeenCalledWith("owner", "chat");
	expect(mocks.recordFailure).not.toHaveBeenCalled();
});

it("brings an image older than the saved work up to date once, then restores", async () => {
	mocks.download.mockResolvedValue(
		JSON.stringify({ workspace: '{"repositories":[]}', native: null }),
	);
	const exec = vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
	mocks.restore
		.mockRejectedValueOnce(new CheckpointBaseMissing())
		.mockResolvedValueOnce({ complete: true });
	await expect(
		restoreSessionWorkspace({ ...machines, exec }, "owner", "chat", "vm-new"),
	).resolves.toEqual({ complete: true });
	expect(mocks.receive).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			owner: "owner",
			name: "repo",
			branch: "main",
			installationId: 7,
			destination: "/home/ubuntu/repo",
			mode: "update",
		}),
	);
	mocks.restore.mockRejectedValue(new CheckpointBaseMissing());
	await expect(
		restoreSessionWorkspace({ ...machines, exec }, "owner", "chat", "vm-new"),
	).rejects.toThrow("older than the saved work");
	expect(mocks.receive).toHaveBeenCalledTimes(2);
});

it("saved work counts as all of the machine's only while it has not been used since", async () => {
	const saved = (runSeconds: unknown) =>
		mocks.download.mockResolvedValue(
			JSON.stringify({
				workspace: '{"repositories":[]}',
				native: null,
				runSeconds,
			}),
		);
	const current = (ran: number | null, vm = "vm") =>
		currentSavedWork(
			{
				...machines,
				exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
				runSeconds: async () => ran,
			},
			"owner",
			"chat",
			vm,
		);
	saved(1000);
	mocks.restore.mockResolvedValue({ complete: true });
	const put = await current(1060);
	expect(await put?.("vm-new")).toBe(true);
	mocks.restore.mockResolvedValue({ complete: false });
	expect(await put?.("vm-new")).toBe(false);
	// Used after the copy, another machine's copy, or no way to tell.
	expect(await current(1100)).toBeNull();
	expect(await current(1060, "another")).toBeNull();
	expect(await current(null)).toBeNull();
	saved(undefined);
	expect(await current(1060)).toBeNull();
	mocks.previous.mockResolvedValue(null);
	expect(await current(1060)).toBeNull();
});

it("notes how long the machine had run when its work was saved", async () => {
	await captureSessionCheckpoint(
		{ ...machines, runSeconds: async () => 1234 },
		"owner",
		"chat",
	);
	expect(JSON.parse(mocks.upload.mock.calls[0]?.[3])).toMatchObject({
		runSeconds: 1234,
	});
});

it("a partial copy is never recorded as a copy of the machine, so the machine that holds the rest stays", async () => {
	mocks.capture.mockResolvedValue({ payload: "most of it", complete: false });
	await captureSessionCheckpoint(machines, "owner", "chat");
	expect(mocks.save).toHaveBeenCalledWith(
		expect.objectContaining({ executorId: "partial:vm" }),
	);
	expect(mocks.clearFailure).toHaveBeenCalledWith("chat");
});

it("an unchanged partial copy is not stored again", async () => {
	mocks.previous.mockResolvedValue({
		object_path: "old",
		executor_id: "partial:vm",
		runner_id: null,
		turn_fingerprint: fingerprint,
		workspace_sha256: createHash("sha256").update("before").digest("hex"),
	});
	mocks.capture.mockResolvedValue({ payload: "before", complete: false });
	await captureSessionCheckpoint(machines, "owner", "chat");
	expect(mocks.confirm).toHaveBeenCalled();
	expect(mocks.upload).not.toHaveBeenCalled();
});

it("a helper on its parent's machine never looks at the home folder", async () => {
	mocks.session.mockResolvedValue({
		...session,
		agentRole: "reviewer",
		parentSessionId: "parent",
	});
	await captureSessionCheckpoint(machines, "owner", "chat");
	expect(mocks.capture).toHaveBeenCalledWith(
		expect.anything(),
		[],
		null,
		expect.any(String),
		{ baseBranches: {} },
	);
});
