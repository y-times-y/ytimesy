import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const source = readFileSync(
	new URL("./project-sidebar.tsx", import.meta.url),
	"utf8",
);
const chatRow = source.slice(source.indexOf("const localOnly = "));

it("has one thread row for every chat: no separate rows, feed or open handler for chats from coding-agent sessions", () => {
	expect(source).not.toMatch(/imported(Rows|Entries|ById)|onOpenImported/i);
	expect(source).toContain("localRows");
});

it("gives a local-only thread an Archive button on hover that keeps it off the list on this computer", () => {
	expect(source).toContain('title="Archive chat"');
	expect(source).toMatch(/onArchiveLocal/);
	// A chat the server lists keeps the ordinary archive; one a browser reads from a computer has none.
	expect(source).toMatch(
		/\) : onDeleteChat && \(canArchiveChat\?\.\(chat\.id\) \?\? true\) \? \(/,
	);
});

it("warms nothing up for a local-only thread: it has no server copy", () => {
	const hover = chatRow.slice(chatRow.indexOf("onPointerEnter"));
	expect(hover.slice(0, 120)).toContain("if (localOnly) return;");
	expect(chatRow).toMatch(/onPointerDown=\{\(\) => \{\s*if \(!localOnly\)/);
});

it("opens a folder group's thread without switching to a project that is only a label", () => {
	expect(chatRow).toMatch(/!isFolderGroup\(project\)/);
});

it("shows the laptop for a chat on this computer, with the source only in its tooltip, and no terminal icon", () => {
	expect(chatRow).toContain("computerTitle(chat)");
	expect(source).not.toContain("SquareTerminal");
});
