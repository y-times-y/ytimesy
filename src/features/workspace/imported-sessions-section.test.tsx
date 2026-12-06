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
			renderHeader={(p) => (
				<div className="sidebar-section-header">
					<h3 id="sidebar-section-imported">Imported{p ? ` ${p}` : ""}</h3>
				</div>
			)}
			renderRow={({ chat: c, project }) => (
				<li
					key={c.id}
					className="sidebar-chat-row"
					data-variant="thread"
					data-project={project.id}
				>
					{c.title}
				</li>
			)}
		/>,
	);

it("is the sidebar's own section and rows: no bespoke imported classes", () => {
	const html = render([chat("a", "/w/widgets", 5)], ["/w/widgets"]);
	expect(html).toContain("sidebar-y-section");
	expect(html).toContain("sidebar-chat-row");
	expect(html).toContain("sidebar-threads");
	expect(html).not.toMatch(/imported-(row|group-head|sessions)\b/);
});

it("the folder is the project row, its sessions are thread rows under it", () => {
	const html = render([chat("a", "/w/widgets", 5)], ["/w/widgets"]);
	expect(html).toContain('<span class="sidebar-chat-title">widgets</span>');
	expect(html).toContain('data-project="imported:/w/widgets"');
	expect(html).toContain("Chat a");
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

it("shows the small progress indicator in the header while the job runs", () => {
	expect(
		render([chat("a", "/w/x", 1)], ["/w/x"], "Importing 41 of 128"),
	).toContain("Importing 41 of 128");
});
