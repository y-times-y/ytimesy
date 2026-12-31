import { resolve } from "node:path";
import { expect, it } from "vitest";
import { serverNode, serverNodeVersion } from "../scripts/server-node";

const root = resolve(import.meta.dirname, "..");

it("reads the one Node version all servers install", () => {
	expect(serverNodeVersion(root)).toMatch(/^\d+\.\d+\.\d+$/);
});

it("refuses to check a release on another Node than the servers'", () => {
	const wanted = `v${serverNodeVersion(root)}`;
	expect(serverNode(root, "/opt/node", () => wanted)).toBe("/opt/node");
	expect(() => serverNode(root, "/opt/node", () => "v24.1.0")).toThrow(
		/Set SERVER_NODE/,
	);
});
