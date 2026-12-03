import assert from "node:assert/strict";
import { test } from "node:test";
import { WORKSPACE_HOSTS } from "./workspace-host-fleet.ts";
import {
	workspaceHostIngress,
	workspaceHostTunnelSlots,
	workspaceHostTunnelsEnabled,
} from "./workspace-host-tunnels.ts";

test("one tunnel per host slot, as many as the fleet's maxSize, named per stage", () => {
	const production = workspaceHostTunnelSlots("production");
	assert.equal(production.length, WORKSPACE_HOSTS.maxSize);
	assert.deepEqual(production[0], {
		slot: 1,
		name: "ytimesy-workspace-host-production-1",
		hostname: "host-1.ws.ytimesy.com",
	});
	// Each further slot follows the pattern.
	assert.deepEqual(production.at(-1), {
		slot: WORKSPACE_HOSTS.maxSize,
		name: `ytimesy-workspace-host-production-${WORKSPACE_HOSTS.maxSize}`,
		hostname: `host-${WORKSPACE_HOSTS.maxSize}.ws.ytimesy.com`,
	});
	const development = workspaceHostTunnelSlots("development");
	assert.equal(development[0]?.name, "ytimesy-workspace-host-development-1");
	assert.equal(development[0]?.hostname, "host-1.ws-dev.ytimesy.com");
});

test("routes the slot's hostname to the agent on localhost:8443, unverified TLS, and nothing else", () => {
	assert.deepEqual(workspaceHostIngress("host-3.ws.ytimesy.com"), [
		{
			hostname: "host-3.ws.ytimesy.com",
			service: "https://localhost:8443",
			originRequest: { noTLSVerify: true },
		},
		{ service: "http_status:404" },
	]);
});

test("is off unless YTIMESY_WORKSPACE_HOST_TUNNELS is exactly true", () => {
	assert.equal(workspaceHostTunnelsEnabled({}), false);
	assert.equal(workspaceHostTunnelsEnabled({ YTIMESY_WORKSPACE_HOST_TUNNELS: "1" }), false);
	assert.equal(workspaceHostTunnelsEnabled({ YTIMESY_WORKSPACE_HOST_TUNNELS: "true" }), true);
});
