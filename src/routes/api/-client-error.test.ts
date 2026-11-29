import { afterEach, expect, it, vi } from "vitest";
import { Route } from "./client-error";

afterEach(() => vi.restoreAllMocks());

it("logs the forensic numbers of a lost run and drops everything else", async () => {
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	const handler = (
		Route.options as never as {
			server: {
				handlers: { POST: (c: { request: Request }) => Promise<Response> };
			};
		}
	).server.handlers.POST;
	const response = await handler({
		request: new Request("http://x/api/client-error", {
			method: "POST",
			body: JSON.stringify({
				kind: "renderer-lost",
				heapMB: 700,
				domNodes: 90_000,
				rows: -4,
				sockets: "x",
				content: "private",
			}),
		}),
	});
	expect(response.status).toBe(204);
	const logged = warn.mock.calls[0]?.[1] as Record<string, unknown>;
	expect(logged).toMatchObject({
		kind: "renderer-lost",
		heapMB: 700,
		domNodes: 90_000,
	});
	expect(logged).not.toHaveProperty("rows");
	expect(logged).not.toHaveProperty("sockets");
	expect(JSON.stringify(logged)).not.toContain("private");
});
