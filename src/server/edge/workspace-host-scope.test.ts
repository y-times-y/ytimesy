import { afterEach, expect, it, vi } from "vitest";

const withDatabaseScope = vi.fn(
	async (_connection: string, run: () => Promise<unknown>) => run(),
);
vi.mock("../adapters/database-scope", () => ({ withDatabaseScope }));

afterEach(() => vi.clearAllMocks());

it("opens each workspace host database call in a scope without TLS (the edge reaches Postgres through Hyperdrive, which does not speak it)", async () => {
	const { workspaceHostScope } = await import("./workspace-host-scope");
	const scoped = workspaceHostScope("postgres://hyperdrive.invalid/db");
	const answer = await scoped(async (a: number, b: number) => a + b)(2, 3);
	expect(answer).toBe(5);
	expect(withDatabaseScope).toHaveBeenCalledOnce();
	const [connection, , sslCa] = withDatabaseScope.mock.calls[0] as unknown[];
	expect(connection).toBe("postgres://hyperdrive.invalid/db");
	// null, not undefined: undefined falls back to DATABASE_SSL_CA and would ask Hyperdrive for TLS.
	expect(sslCa).toBeNull();
});
