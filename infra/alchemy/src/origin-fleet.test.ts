import assert from "node:assert/strict";
import { test } from "node:test";
import { EDGE_ORIGIN_PATH, ORIGIN, ORIGIN_PARAMETERS, originIngress } from "./origin-fleet.ts";

test("one small ARM instance size, a group of 2 to 8, in us-east-1 with a single size constant", () => {
	assert.equal(ORIGIN.instanceType, "c7g.large");
	assert.match(ORIGIN.instanceType, /^c7g\./, "Graviton (arm64), as the user data's Node and AWS CLI builds assume");
	// Two always (the app host is served from here), room to grow to eight.
	assert.equal(ORIGIN.minSize, 2);
	assert.equal(ORIGIN.maxSize, 8);
	// c7g.large on demand: $0.0725 an hour for 730 hours.
	assert.equal(ORIGIN.instanceMonthlyUsd, Math.round(0.0725 * 730 * 100) / 100);
});

test("the tunnel sends the edge routes to the edge origin and everything else to the web server, then 404", () => {
	assert.deepEqual(originIngress("origin.example.test"), [
		{ hostname: "origin.example.test", path: EDGE_ORIGIN_PATH, service: `http://127.0.0.1:${ORIGIN.edgePort}` },
		{ hostname: "origin.example.test", service: `http://127.0.0.1:${ORIGIN.webPort}` },
		{ service: "http_status:404" },
	]);
	const edge = new RegExp(EDGE_ORIGIN_PATH);
	for (const path of ["/box/v1/socket", "/box/v1", "/claude-code/mcp", "/git/o/r.git/info/refs", "/machine-git/grant", "/delta", "/health"])
		assert.ok(edge.test(path), path);
	for (const path of ["/", "/box", "/boxes/v1", "/gitlab", "/claude-codex", "/assets/x.js", "/api/github/x", "/healthz", "/healthy"])
		assert.ok(!edge.test(path), path);
});

test("an app hostname goes to the web server only (the edge routes stay on the origin hostname)", () => {
	assert.deepEqual(originIngress("origin.example.test", ["app.example.test"]), [
		{ hostname: "origin.example.test", path: EDGE_ORIGIN_PATH, service: `http://127.0.0.1:${ORIGIN.edgePort}` },
		{ hostname: "origin.example.test", service: `http://127.0.0.1:${ORIGIN.webPort}` },
		{ hostname: "app.example.test", service: `http://127.0.0.1:${ORIGIN.webPort}` },
		{ service: "http_status:404" },
	]);
});

test("the app host ytimesy.com is an ingress-only name: the tunnel serves it, but the stack never creates its DNS record", async () => {
	const { ORIGIN_APP_HOSTNAMES, ORIGIN_APP_INGRESS_ONLY } = await import("./origin-fleet.ts");
	assert.deepEqual([...ORIGIN_APP_INGRESS_ONLY], ["ytimesy.com"]);
	// DNS records are made only for the rehearsal names; ytimesy.com is moved by hand (docs/aws-origin-runbook.md, cutover step 5).
	assert.ok(!ORIGIN_APP_HOSTNAMES.includes("ytimesy.com" as never));
	const rules = originIngress(ORIGIN.hostname, [...ORIGIN_APP_HOSTNAMES, ...ORIGIN_APP_INGRESS_ONLY]);
	const hosts = rules.flatMap((rule) => ("hostname" in rule ? [rule.hostname] : []));
	assert.ok(hosts.includes("ytimesy.com"));
	assert.ok(hosts.includes("app-test.ytimesy.com"));
	// The last rule is still the catch-all 404.
	assert.deepEqual(rules.at(-1), { service: "http_status:404" });
});

test("every parameter is under one prefix, and the release pointer is separate from the settings", () => {
	for (const name of Object.values(ORIGIN_PARAMETERS)) assert.ok(name.startsWith(`${ORIGIN.ssmPrefix}/`), name);
	assert.equal(ORIGIN_PARAMETERS.envPrefix, `${ORIGIN.ssmPrefix}/env/`);
	assert.ok(!ORIGIN_PARAMETERS.tunnelToken.startsWith(ORIGIN_PARAMETERS.envPrefix));
	assert.equal(ORIGIN.hostname, "origin.ytimesy.com");
});

test("the origin may wake or retire the workspace host groups by desired capacity and nothing else in Auto Scaling", async () => {
	const { originHostScalingPolicy } = await import("./origin-fleet.ts");
	const policy = originHostScalingPolicy(["ytimesy-workspace-host", "ytimesy-workspace-host-fc"]);
	const actions = policy.Statement.flatMap((statement) => [...statement.Action]);
	assert.deepEqual(actions.sort(), ["autoscaling:DescribeAutoScalingGroups", "autoscaling:SetDesiredCapacity"]);
	const write = policy.Statement.find((statement) => statement.Action.includes("autoscaling:SetDesiredCapacity"));
	const resources = [write?.Resource].flat();
	assert.equal(resources.length, 2);
	assert.match(resources[0] ?? "", /autoScalingGroupName\/ytimesy-workspace-host$/);
	assert.match(resources[1] ?? "", /autoScalingGroupName\/ytimesy-workspace-host-fc$/);
	// Exact group names only: no wildcard may reach the turn box or origin groups.
	for (const resource of resources) assert.doesNotMatch(resource ?? "", /\*\/|name\/\*|-\*$/);
});

test("a single group name still gives the one-resource policy", async () => {
	const { originHostScalingPolicy } = await import("./origin-fleet.ts");
	const write = originHostScalingPolicy("ytimesy-workspace-host").Statement.find((statement) => statement.Action.includes("autoscaling:SetDesiredCapacity"));
	assert.match([write?.Resource].flat()[0] ?? "", /autoScalingGroupName\/ytimesy-workspace-host$/);
	assert.equal([write?.Resource].flat().length, 1);
});
