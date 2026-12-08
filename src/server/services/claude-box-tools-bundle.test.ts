import { expect, it, vi } from "vitest";

it("says plainly that the tool server is missing when it cannot be read (the desktop's CJS bundle has no import.meta.url)", async () => {
	vi.resetModules();
	vi.doMock("node:fs", () => ({
		readFileSync: () => {
			throw new Error("ENOENT");
		},
	}));
	const { claudeBoxToolsBundle } = await import("./claude-box-tools-bundle");
	expect(() => claudeBoxToolsBundle()).toThrow(
		/Claude runner's tool server is not part of this build/,
	);
	vi.doUnmock("node:fs");
});
