import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { LocalChatListEntry } from "#/domain/local-chat-reads";

vi.mock("../local-import/use-session-scan", () => ({
	useAllowedFolders: () => ["/w/widgets"],
}));

import { ImportedSessionsFeed } from "./imported-sessions-section";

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

it("draws nothing itself: the Threads list owns every row and heading", () => {
	const html = renderToStaticMarkup(
		<ImportedSessionsFeed
			entries={[chat("a", "/w/widgets", 5)]}
			onRows={() => undefined}
		/>,
	);
	expect(html).toBe("");
	expect(html).not.toMatch(/imported/i);
});
