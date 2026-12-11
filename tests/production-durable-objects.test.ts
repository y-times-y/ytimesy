import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");

/** The `{ "name": ..., "class_name": ... }` pairs of one durable_objects block. */
function bindings(block: string) {
	return [
		...block.matchAll(/"name":\s*"(\w+)",\s*"class_name":\s*"(\w+)"/g),
	].map(([, name, className]) => ({ name, className }));
}

it("binds every edge Durable Object in the production stack that the edge's own config declares", () => {
	// The edge Worker's config is what development deploys and what the code is
	// typed against; production is deployed by the Alchemy stack, which lists
	// its bindings by hand. A class missing there is undefined in production:
	// the DeviceHub was (2026-12-11), so a computer's chats could not be read
	// from the web ("Not available yet") and its standing connection never opened.
	const config = read("wrangler.edge-executor.jsonc");
	const production = config.slice(config.indexOf('"production": {'));
	const declared = bindings(
		production.slice(
			production.indexOf('"durable_objects"'),
			production.indexOf('"code_update_strategy"'),
		),
	);
	expect(declared.length).toBeGreaterThanOrEqual(6);
	const stack = read("infra/alchemy/cloudflare.run.ts");
	const edge = stack.slice(
		stack.indexOf('Cloudflare.Worker("Edge"'),
		stack.indexOf('Cloudflare.Worker("Web"'),
	);
	for (const { name, className } of declared)
		expect(edge, `${name} (${className})`).toContain(
			`${name}: Cloudflare.Workers.DurableObject("${className}")`,
		);
});
