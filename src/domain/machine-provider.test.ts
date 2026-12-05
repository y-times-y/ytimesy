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
			preferred: false,
		});
		expect(
			ec2WorkspacesAllowedFor(
				{
					YTIMESY_EC2_WORKSPACES: "1",
					YTIMESY_EC2_WORKSPACE_USERS: " u1 , u2",
				},
				"u2",
			),
		).toEqual({ enabled: true, userAllowed: true, preferred: false });
		expect(
			ec2WorkspacesAllowedFor({ YTIMESY_EC2_WORKSPACE_USERS: "*" }, "anyone")
				.userAllowed,
		).toBe(true);
	});

	it('prefers EC2 only for explicitly listed ids that are also allowed, never for "*"', () => {
		const env = {
			YTIMESY_EC2_WORKSPACES: "1",
			YTIMESY_EC2_WORKSPACE_USERS: "owner,other",
			YTIMESY_EC2_PREFER_USERS: " owner ,*",
		};
		expect(ec2WorkspacesAllowedFor(env, "owner").preferred).toBe(true);
		expect(ec2WorkspacesAllowedFor(env, "other").preferred).toBe(false);
		expect(ec2WorkspacesAllowedFor(env, "stranger").preferred).toBe(false);
		// Listed for preference but not allowed: stays on Freestyle.
		expect(
			ec2WorkspacesAllowedFor(
				{ ...env, YTIMESY_EC2_WORKSPACE_USERS: "other" },
				"owner",
			).preferred,
		).toBe(false);
	});

	it('lists a family of users by prefix ("ytimesy-load-*"): allowed and preferred, nothing else; a bare "*" still never prefers', () => {
		const env = {
			YTIMESY_EC2_WORKSPACES: "1",
			YTIMESY_EC2_WORKSPACE_USERS: "owner,ytimesy-load-*",
			YTIMESY_EC2_PREFER_USERS: "owner,ytimesy-load-*",
		};
		expect(ec2WorkspacesAllowedFor(env, "ytimesy-load-007")).toEqual({
			enabled: true,
			userAllowed: true,
			preferred: true,
		});
		expect(ec2WorkspacesAllowedFor(env, "ytimesy-loader").userAllowed).toBe(
			false,
		);
		expect(ec2WorkspacesAllowedFor(env, "ytimesy-load").userAllowed).toBe(
			false,
		);
		expect(ec2WorkspacesAllowedFor(env, "stranger").userAllowed).toBe(false);
		// A prefix in the preference list does not make a user allowed.
		expect(
			ec2WorkspacesAllowedFor(
				{ ...env, YTIMESY_EC2_WORKSPACE_USERS: "owner" },
				"ytimesy-load-007",
			),
		).toEqual({ enabled: true, userAllowed: false, preferred: false });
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

describe("EC2 first: the default for everyone allowed", () => {
	const base = {
		YTIMESY_EC2_WORKSPACES: "1",
		YTIMESY_EC2_WORKSPACE_USERS: "*",
	};
	it("prefers EC2 for every allowed user when YTIMESY_EC2_FIRST is on", () => {
		expect(
			ec2WorkspacesAllowedFor({ ...base, YTIMESY_EC2_FIRST: "1" }, "anyone"),
		).toMatchObject({ enabled: true, userAllowed: true, preferred: true });
	});
	it("does not prefer EC2 by default for a user outside the prefer list", () => {
		expect(ec2WorkspacesAllowedFor(base, "anyone").preferred).toBe(false);
	});
	it("never prefers EC2 for a user who is not allowed", () => {
		expect(
			ec2WorkspacesAllowedFor(
				{
					YTIMESY_EC2_WORKSPACES: "1",
					YTIMESY_EC2_WORKSPACE_USERS: "someone",
					YTIMESY_EC2_FIRST: "1",
				},
				"anyone",
			),
		).toMatchObject({ userAllowed: false, preferred: false });
	});
});
