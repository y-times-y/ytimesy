import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { captureServerException } from "./adapters/analytics";
import { endpoint, requireSameOrigin } from "./http";

vi.mock("./adapters/analytics", () => ({
	captureServerException: vi.fn(),
}));

const APP = "http://127.0.0.1:3000";

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return sourceFiles(path);
		return /\.fn\.ts$/.test(name) ? [path] : [];
	});
}

describe("requireSameOrigin", () => {
	it("refuses a same-origin POST without a JSON body", () => {
		const request = new Request(`${APP}/_serverFn/x`, {
			method: "POST",
			headers: { origin: APP },
		});
		expect(() => requireSameOrigin(request)).toThrow();
	});

	// A server function called with no data sends no body and no content
	// type, so requireSameOrigin answers 415 and the call can never succeed.
	it("is only used by POST server functions that take input", () => {
		const offenders = sourceFiles("src").flatMap((file) => {
			const source = readFileSync(file, "utf8");
			return [
				...source.matchAll(
					/export const (\w+) = createServerFn\(\{ method: "POST" \}\)\.handler\(([\s\S]*?)\n\);/g,
				),
			]
				.filter((match) => match[2].includes("requireSameOrigin("))
				.map((match) => `${file}: ${match[1]}`);
		});
		expect(offenders).toEqual([]);
	});
});

describe("endpoint", () => {
	it("answers a busy database with 503 and a retry message, not the GitHub one", async () => {
		const response = await endpoint(async () => {
			throw new Error("Timed out while waiting for an open slot in the pool.");
		});
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({
			error: "The database is busy. Try again in a moment.",
		});
	});

	it("keeps the reconnect message for other failures and for expired GitHub access", async () => {
		const other = await endpoint(async () => {
			throw new Error("boom");
		});
		expect(other.status).toBe(502);
		const expired = await endpoint(async () => {
			throw Object.assign(new Error("Bad credentials"), { status: 401 });
		});
		expect(expired.status).toBe(409);
	});
});

// 2026-12-28: "#12" in a chat that is no issue answered "reconnect GitHub".
it("answers a missing GitHub page as not found, not as a failure", async () => {
	vi.mocked(captureServerException).mockClear();
	const missing = Object.assign(new Error("Not Found"), { status: 404 });
	const response = await endpoint(() => Promise.reject(missing));
	expect(response.status).toBe(404);
	expect((await response.json()).error).not.toMatch(/reconnect/i);
	expect(captureServerException).not.toHaveBeenCalled();
});
