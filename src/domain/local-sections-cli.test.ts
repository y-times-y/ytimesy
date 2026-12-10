import { expect, it } from "vitest";
import { localRouteId } from "./local-route";
import { localSections, sectionsNeedingCliUpdate } from "./local-sections";

const models = [
	"claude-sonnet-5-5",
	"claude-fable-5-2",
	"claude-mythos-5-2",
].map((id) => ({
	id: localRouteId("claude-code", id),
	label: id,
	provider: "claude-code" as const,
}));
const claudeRows = (version: string | null | undefined) =>
	localSections(models, { claudeCodeVersion: version }).find(
		(section) => section.id === "claude-code",
	)?.rows ?? [];

it("locks the models an old Claude Code cannot start, and no others", () => {
	const rows = claudeRows("2.1.300");
	expect(rows.map((row) => Boolean(row.needsCliUpdate))).toEqual([
		false,
		true,
		true,
	]);
	expect(rows[1]?.needsCliUpdate).toEqual({
		cli: "claude",
		minimum: "2.1.321",
	});
	// The route stays, so a chat already on the model still shows it.
	expect(rows[1]?.route).toBe(models[1]?.id);
});

it("unlocks every model once the installed version is new enough", () => {
	expect(
		sectionsNeedingCliUpdate(
			localSections(models, { claudeCodeVersion: "2.1.321" }),
		),
	).toEqual([]);
	expect(claudeRows("2.1.337").some((row) => row.needsCliUpdate)).toBe(false);
});

it("locks nothing while the version is unknown", () => {
	expect(claudeRows(null).some((row) => row.needsCliUpdate)).toBe(false);
	expect(claudeRows(undefined).some((row) => row.needsCliUpdate)).toBe(false);
});

it("never locks a Codex row", () => {
	const codex = localSections(
		[
			{
				id: localRouteId("codex", "gpt-6-astra"),
				label: "x",
				provider: "codex",
			},
		],
		{ claudeCodeVersion: "0.0.1" },
	);
	expect(sectionsNeedingCliUpdate(codex)).toEqual([]);
});
