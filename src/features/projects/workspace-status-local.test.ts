import { afterEach, expect, it, vi } from "vitest";
import { workspaceStatusQuery } from "./workspace-status";

afterEach(() => vi.unstubAllGlobals());

it("asks the server nothing about the environment of a project of this computer", async () => {
	const fetched = vi.fn(async () => new Response("null"));
	vi.stubGlobal("fetch", fetched);
	const query = workspaceStatusQuery("local-0123456789abcdef");
	const run = query.queryFn as unknown as () => Promise<unknown>;
	expect(await run()).toBeNull();
	expect(fetched).not.toHaveBeenCalled();
});

it("still asks for a project of the server's", async () => {
	const fetched = vi.fn(
		async () =>
			new Response(JSON.stringify(null), {
				headers: { "content-type": "application/json" },
			}),
	);
	vi.stubGlobal("fetch", fetched);
	const run = workspaceStatusQuery("22222222-2222-4222-8222-222222222222")
		.queryFn as unknown as () => Promise<unknown>;
	await run();
	expect(fetched).toHaveBeenCalledTimes(1);
});
