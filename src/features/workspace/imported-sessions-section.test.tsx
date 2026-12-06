import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { LocalChatListEntry } from "#/domain/local-chat-reads";
import { importedChatGroups } from "#/domain/session-import-view";
import { ImportedSessionsView } from "./imported-sessions-section";

const chat = (id: string, folder: string, at: number): LocalChatListEntry => ({
	id,
	title: `Chat ${id}`,
	folder,
	state: "idle",
	updatedAt: 1,
	itemsRev: 1,
	complete: true,
	imported: { from: "Claude Code", originalUpdatedAt: at },
});
const render = (
	entries: LocalChatListEntry[],
	allowed: string[],
	progress: string | null = null,
) =>
	renderToStaticMarkup(
		<ImportedSessionsView
			groups={importedChatGroups(entries, allowed)}
			progress={progress}
			onOpen={() => {}}
		/>,
	);

it("groups under the folder's name with the original title and its source", () => {
	const html = render([chat("a", "/w/widgets", 5)], ["/w/widgets"]);
	expect(html).toContain("widgets");
	expect(html).toContain("Chat a");
	expect(html).toContain("Imported from Claude Code");
});

it("a folder that is not added shows 'Add folder to continue'", () => {
	expect(render([chat("a", "/w/x", 1)], [])).toContain(
		"Add folder to continue",
	);
});

it("collapses a folder with more than five sessions and keeps a small one open", () => {
	const six = Array.from({ length: 6 }, (_, n) => chat(`s${n}`, "/w/big", n));
	const html = render(six, ["/w/big"]);
	expect(html).toContain('aria-expanded="false"');
	expect(html).not.toContain("Chat s0");
	expect(render([chat("a", "/w/x", 1)], ["/w/x"])).toContain(
		'aria-expanded="true"',
	);
});

it("shows the small progress indicator while the job runs", () => {
	expect(
		render([chat("a", "/w/x", 1)], ["/w/x"], "Importing 41 of 128"),
	).toContain("Importing 41 of 128");
});
