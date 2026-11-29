import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceId } from "#/domain/ids";
import type { WorkspaceMachines } from "#/server/services/workspace-machines";

const query = vi.fn();
vi.mock("../database", () => ({ database: () => ({ query }) }));

const {
	databaseMachineProviderLookup,
	ec2WorkspaceHostConfig,
	withEc2Workspaces,
} = await import("./live");

const signingKey = generateKeyPairSync("ed25519")
	.privateKey.export({ format: "der", type: "pkcs8" })
	.toString("base64");
const freestyle = { exec: vi.fn() } as unknown as WorkspaceMachines;

describe("withEc2Workspaces", () => {
	beforeEach(() => query.mockReset());

	it("is the Freestyle object itself until hosts and a key are configured", () => {
		expect(withEc2Workspaces(freestyle, { env: {} })).toBe(freestyle);
		expect(
			withEc2Workspaces(freestyle, {
				env: { YTIMESY_EC2_WORKSPACE_HOSTS: "https://h.test" },
			}),
		).toBe(freestyle);
		expect(
			withEc2Workspaces(freestyle, {
				env: {
					YTIMESY_EC2_WORKSPACE_HOSTS: "https://h.test",
					YTIMESY_WORKSPACE_HOST_SIGNING_KEY: "short",
				},
			}),
		).toBe(freestyle);
		expect(query).not.toHaveBeenCalled();
	});

	it("dispatches once both are set", () => {
		const env = {
			YTIMESY_EC2_WORKSPACE_HOSTS: "https://h.test",
			YTIMESY_WORKSPACE_HOST_SIGNING_KEY: signingKey,
		};
		expect(ec2WorkspaceHostConfig(env)).toEqual({
			hosts: ["https://h.test"],
			signingKey,
		});
		expect(withEc2Workspaces(freestyle, { env })).not.toBe(freestyle);
	});

	it("remembers an EC2 machine, asks again about another after a while, and falls back to Freestyle when the lookup fails", async () => {
		const lookup = databaseMachineProviderLookup();
		query.mockResolvedValueOnce({ rows: [{ "?column?": 1 }] });
		expect(await lookup.ofMachine(WorkspaceId("ws-on-ec2-1"))).toBe("ec2");
		expect(await lookup.ofMachine(WorkspaceId("ws-on-ec2-1"))).toBe("ec2");
		query.mockResolvedValueOnce({ rows: [] });
		expect(await lookup.ofMachine(WorkspaceId("vm-freestyle-2"))).toBe(
			"freestyle",
		);
		expect(await lookup.ofMachine(WorkspaceId("vm-freestyle-2"))).toBe(
			"freestyle",
		);
		expect(query).toHaveBeenCalledTimes(2);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		query.mockRejectedValueOnce(new Error("no database scope"));
		expect(await lookup.ofNewMachine("ytimesy-ag-0123456789abcdef")).toBe(
			"freestyle",
		);
		expect(warn).toHaveBeenCalledTimes(1);
		warn.mockRestore();
		// A slug that is not a chat machine's never reaches the database.
		expect(await lookup.ofNewMachine("ytimesy-env-template")).toBe("freestyle");
		expect(query).toHaveBeenCalledTimes(3);
	});
});
