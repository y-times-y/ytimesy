import { describe, expect, it } from "vitest";
import {
	failureMessage,
	plainServerMessage,
	isWorkspaceAtCapacity,
	isWorkspaceComputeAllowanceExhausted,
	workspaceLooksGone,
} from "./failure-message";

describe("failureMessage", () => {
	it("unwraps Effect.tryPromise UnknownException to the inner error", () => {
		expect(
			failureMessage({
				_tag: "UnknownException",
				message: "An unknown error occurred in Effect.tryPromise",
				error: {
					_tag: "WorkspaceCommandError",
					message: "VM not found",
				},
			}),
		).toBe("VM not found");
	});

	it("keeps a normal Error message", () => {
		expect(failureMessage(new Error("Desktop failed to start."))).toBe(
			"Desktop failed to start.",
		);
	});
});

describe("workspaceLooksGone", () => {
	it("recognizes a missing Freestyle VM", () => {
		expect(workspaceLooksGone("VM not found")).toBe(true);
		expect(workspaceLooksGone("No such VM in this team")).toBe(true);
		expect(workspaceLooksGone("Freestyle API 404")).toBe(true);
		expect(workspaceLooksGone("Codex login timed out")).toBe(false);
		expect(workspaceLooksGone("codex binary not found")).toBe(false);
	});
});

describe("isWorkspaceAtCapacity", () => {
	it("recognizes the Freestyle VM cap before and after the public rewrite", () => {
		expect(isWorkspaceAtCapacity("LIMIT_EXCEEDED: limit of 5 VMs")).toBe(true);
		expect(
			isWorkspaceAtCapacity(
				"This Freestyle plan is at its VM limit. Delete an unused agent session or raise the quota before starting another. Pausing a VM does not free a slot.",
			),
		).toBe(true);
		expect(isWorkspaceAtCapacity("Snapshot sh-old not found")).toBe(false);
	});
});

describe("isWorkspaceComputeAllowanceExhausted", () => {
	it("recognizes Freestyle vcpu and memory time allowance errors", () => {
		expect(
			isWorkspaceComputeAllowanceExhausted(
				"Cannot start this VM because the allowance for vcpu_time, memory_time has been used. Add a card to unlock the full Free allowance, wait for the allowance to reset, or upgrade to Hobby; then resume the VM manually.",
			),
		).toBe(true);
		expect(
			isWorkspaceComputeAllowanceExhausted(
				"This Freestyle plan has used its vCPU-hour allowance. Wait for the allowance to reset or upgrade the plan, then resume the VM.",
			),
		).toBe(true);
		expect(isWorkspaceComputeAllowanceExhausted("LIMIT_EXCEEDED")).toBe(false);
	});
});

describe("plainServerMessage", () => {
	it("says what to do when a computer is offline or not paired", () => {
		expect(
			plainServerMessage(
				"Mac mini is offline. Open ytimesy there, or pick another place.",
			),
		).toBe(
			"Mac mini is offline. Open ytimesy on it, or run this chat in the cloud.",
		);
		expect(
			plainServerMessage("That computer is not paired with your account."),
		).toBe(
			"This computer is not connected. Turn on Run chats here in Settings, This computer.",
		);
	});
	it("explains a stopped run without 'worker'", () => {
		const text = plainServerMessage(
			"The worker disconnected. Inspect the workspace before continuing; uncertain tool calls were not replayed.",
		);
		expect(text).not.toMatch(/worker|replayed/i);
		expect(text).toContain("stopped");
	});
	it("leaves other messages alone", () => {
		expect(plainServerMessage("Pick a model.")).toBe("Pick a model.");
	});
});
