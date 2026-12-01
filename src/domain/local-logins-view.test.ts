import { describe, expect, it } from "vitest";
import { foundLoginRows } from "./local-logins-view";

const none = {
	codexCli: { version: null, login: false },
	grokCli: { version: null, login: false },
	xaiEnvKey: false,
};

describe("foundLoginRows", () => {
	it("shows nothing when nothing was found or the app did not look", () => {
		expect(foundLoginRows(undefined, [])).toEqual([]);
		expect(foundLoginRows(none, [])).toEqual([]);
	});

	it("offers Use it for a signed-in Codex CLI that is not in use yet", () => {
		const rows = foundLoginRows(
			{ ...none, codexCli: { version: "0.161.0", login: true } },
			[],
		);
		expect(rows).toEqual([
			{
				key: "codex-cli",
				title: "ChatGPT plan (Codex CLI)",
				status: "Codex CLI 0.161.0 is signed in on this computer.",
				use: "codex-cli",
			},
		]);
	});

	it("says what is missing for a Codex CLI that is not signed in", () => {
		const [row] = foundLoginRows(
			{ ...none, codexCli: { version: "0.161.0", login: false } },
			[],
		);
		expect(row?.use).toBeUndefined();
		expect(row?.status).toBe("Codex CLI 0.161.0 found. Run codex login first.");
	});

	it("drops the Codex row once that login is in use", () => {
		expect(
			foundLoginRows({ ...none, codexCli: { version: "0.1.0", login: true } }, [
				"codex",
			]),
		).toEqual([]);
	});

	it("offers an xAI key from the environment, and names a Grok CLI login honestly", () => {
		const rows = foundLoginRows(
			{
				...none,
				grokCli: { version: "1.0.46", login: true },
				xaiEnvKey: true,
			},
			[],
		);
		expect(rows.map((row) => [row.key, row.use])).toEqual([
			["xai-env", "xai-env"],
			["grok-cli", undefined],
		]);
		expect(rows[1]?.status).toMatch(/xAI key/);
		expect(foundLoginRows({ ...none, xaiEnvKey: true }, ["xai"])).toEqual([]);
	});
});
