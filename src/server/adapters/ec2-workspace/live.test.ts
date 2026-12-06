import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceId } from "#/domain/ids";
import { derivedWorkspaceHostSigningKey } from "#/domain/workspace-host-key";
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
			preferRuntime: "firecracker",
		});
		expect(withEc2Workspaces(freestyle, { env })).not.toBe(freestyle);
	});

	it("prefers Firecracker hosts for new workspaces unless YTIMESY_EC2_PREFER_FIRECRACKER is off", () => {
		const env = {
			YTIMESY_EC2_WORKSPACE_HOSTS: "https://h.test",
			YTIMESY_WORKSPACE_HOST_SIGNING_KEY: signingKey,
		};
		expect(ec2WorkspaceHostConfig(env)?.preferRuntime).toBe("firecracker");
		expect(
			ec2WorkspaceHostConfig({ ...env, YTIMESY_EC2_PREFER_FIRECRACKER: "on" })
				?.preferRuntime,
		).toBe("firecracker");
		expect(
			ec2WorkspaceHostConfig({ ...env, YTIMESY_EC2_PREFER_FIRECRACKER: "off" })
				?.preferRuntime,
		).toBeUndefined();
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

	it("signs with the key derived from BETTER_AUTH_SECRET when no key is set", () => {
		const root = "r".repeat(40);
		expect(
			ec2WorkspaceHostConfig({
				YTIMESY_EC2_WORKSPACE_HOSTS: "https://h.test",
				BETTER_AUTH_SECRET: root,
			}),
		).toEqual({
			hosts: ["https://h.test"],
			signingKey: derivedWorkspaceHostSigningKey(root),
			preferRuntime: "firecracker",
		});
	});

	it("takes the hosts from workspace_host when YTIMESY_WORKSPACE_HOSTS_FROM_DATABASE is on, cached for 10 s", async () => {
		const env = {
			YTIMESY_WORKSPACE_HOSTS_FROM_DATABASE: "1",
			BETTER_AUTH_SECRET: "r".repeat(40),
		};
		const config = ec2WorkspaceHostConfig(env);
		expect(config?.hosts).toEqual([]);
		query.mockResolvedValueOnce({
			rows: [{ hostname: "host-1.ws.example.test" }],
		});
		expect(await config?.listHosts?.()).toEqual([
			"https://host-1.ws.example.test",
		]);
		expect(await config?.listHosts?.()).toEqual([
			"https://host-1.ws.example.test",
		]);
		expect(query).toHaveBeenCalledTimes(1);
		expect(String(query.mock.calls[0]?.[0])).toMatch(/workspace_host/);
		expect(withEc2Workspaces(freestyle, { env })).not.toBe(freestyle);
		// Off: the fixed list only, the database is never asked.
		expect(
			ec2WorkspaceHostConfig({ BETTER_AUTH_SECRET: "r".repeat(40) }),
		).toBeNull();
	});
});
