import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import type { PublicCodexSession } from "#/server/services/codex-workspace-session";
import { sessionReconciliationQuery } from "./session-reconciliation";

const selection = {
	projectId: "project",
	sessionId: "session",
	harnessId: "codex" as const,
};
it("deduplicates concurrent reads for the same chat and epoch", async () => {
	const client = new QueryClient();
	const read = vi.fn(
		async () => ({ agentSessionId: "session" }) as PublicCodexSession,
	);
	const options = sessionReconciliationQuery(selection, 1, read);
	const [first, second] = await Promise.all([
		client.fetchQuery(options),
		client.fetchQuery(options),
	]);
	expect(read).toHaveBeenCalledTimes(1);
	expect(first).toEqual(second);
	expect(first.epoch).toBe(1);
	client.clear();
});
it("keeps sessions, providers, projects and turn epochs in distinct cache entries", () => {
	const base = sessionReconciliationQuery(selection, 1).queryKey;
	for (const next of [
		{ ...selection, sessionId: "other" },
		{ ...selection, projectId: "other" },
		{ ...selection, harnessId: "api" as const },
	]) {
		expect(sessionReconciliationQuery(next, 1).queryKey).not.toEqual(base);
	}
	expect(sessionReconciliationQuery(selection, 2).queryKey).not.toEqual(base);
});
it("discards the response from a cancelled read", async () => {
	const client = new QueryClient();
	let complete!: (value: PublicCodexSession) => void;
	const read = () =>
		new Promise<PublicCodexSession>((resolve) => {
			complete = resolve;
		});
	const options = sessionReconciliationQuery(selection, 1, read);
	const pending = client.fetchQuery(options);
	const rejected = expect(pending).rejects.toThrow();
	await client.cancelQueries({ queryKey: options.queryKey });
	complete({ agentSessionId: "session" } as PublicCodexSession);
	await rejected;
	expect(client.getQueryData(options.queryKey)).toBeUndefined();
	client.clear();
});

it("tries again when a computer's chat could not be read for a moment, and not when its computer is off", async () => {
	vi.useFakeTimers();
	try {
		const client = new QueryClient();
		const fails = (code: string) =>
			Object.assign(new Error(code), { code }) as Error;
		const passing = vi
			.fn(async () => ({ agentSessionId: "session" }) as PublicCodexSession)
			.mockRejectedValueOnce(fails("busy"));
		const read = client.fetchQuery(
			sessionReconciliationQuery(selection, 1, passing),
		);
		await vi.advanceTimersByTimeAsync(2000);
		expect((await read).view.agentSessionId).toBe("session");
		expect(passing).toHaveBeenCalledTimes(2);

		const off = vi.fn(() => Promise.reject(fails("computer-off")));
		await expect(
			client.fetchQuery(sessionReconciliationQuery(selection, 2, off)),
		).rejects.toThrow("computer-off");
		expect(off).toHaveBeenCalledTimes(1);
		client.clear();
	} finally {
		vi.useRealTimers();
	}
});
