import { describe, expect, it } from "vitest";
import { agentSessionMachineSlug } from "./agent-session";
import {
	ec2WorkspaceHosts,
	ec2WorkspacesAllowedFor,
	MachineOperationUnavailable,
	parseMachineProviderKind,
	sessionIdRangeOfMachineSlug,
} from "./machine-provider";

describe("machine provider", () => {
	it("reads unknown or missing values as Freestyle", () => {
		expect(parseMachineProviderKind("ec2")).toBe("ec2");
		expect(parseMachineProviderKind(undefined)).toBe("freestyle");
		expect(parseMachineProviderKind("gcp")).toBe("freestyle");
	});

	it("is off by default and parses users like YTIMESY_BOX_TURN_USERS", () => {
		expect(ec2WorkspacesAllowedFor({}, "u1")).toEqual({
			enabled: false,
			userAllowed: false,
		});
		expect(
			ec2WorkspacesAllowedFor(
				{
					YTIMESY_EC2_WORKSPACES: "1",
					YTIMESY_EC2_WORKSPACE_USERS: " u1 , u2",
				},
				"u2",
			),
		).toEqual({ enabled: true, userAllowed: true });
		expect(
			ec2WorkspacesAllowedFor({ YTIMESY_EC2_WORKSPACE_USERS: "*" }, "anyone")
				.userAllowed,
		).toBe(true);
	});

	it("keeps only http(s) host URLs", () => {
		expect(
			ec2WorkspaceHosts(
				"https://a.example, ftp://b, nonsense,http://10.0.0.2:8080",
			),
		).toEqual(["https://a.example", "http://10.0.0.2:8080"]);
	});

	it("finds the chat id range of its machine slugs", () => {
		const id = "0123abcd-4567-89ef-aaaa-bbbbccccdddd";
		const range = sessionIdRangeOfMachineSlug(agentSessionMachineSlug(id, 3));
		expect(range).toEqual({
			from: "0123abcd-4567-89ef-0000-000000000000",
			to: "0123abcd-4567-89ef-ffff-ffffffffffff",
		});
		expect(id >= (range?.from ?? "") && id <= (range?.to ?? "")).toBe(true);
		expect(sessionIdRangeOfMachineSlug("ytimesy-env-x")).toBeNull();
	});

	it("names the operation in a user-safe message", () => {
		expect(new MachineOperationUnavailable("ec2", "Terminal").message).toBe(
			"Terminal is not available on this machine yet.",
		);
	});
});
