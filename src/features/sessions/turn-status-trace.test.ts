import { afterEach, expect, it, vi } from "vitest";
import { noteTurnStatus } from "./turn-status-trace";

afterEach(() => vi.unstubAllGlobals());

it("does no work unless a journey put the list on the page", () => {
	const detail = vi.fn();
	noteTurnStatus("read", detail);
	vi.stubGlobal("window", {});
	noteTurnStatus("read", detail);
	expect(detail).not.toHaveBeenCalled();
});

it("keeps the last writers, by name", () => {
	const page = { __turnStatusTrace: [] as string[] };
	vi.stubGlobal("window", page);
	for (let i = 0; i < 205; i++) noteTurnStatus("read", () => ({ i }));
	expect(page.__turnStatusTrace).toHaveLength(200);
	expect(page.__turnStatusTrace.at(-1)).toMatch(/^\d+ read \{"i":204\}$/);
});
