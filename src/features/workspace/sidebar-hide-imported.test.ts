import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const source = readFileSync(
	new URL("./project-sidebar.tsx", import.meta.url),
	"utf8",
);
const chatRow = source.slice(
	source.indexOf("sidebar-btn-${chat.id}") > -1
		? source.indexOf("sidebar-btn-${chat.id}")
		: source.indexOf("const importedRow = importedById.get(chat.id)"),
);

it("gives an imported thread an Archive button on hover that keeps it off the list on this computer", () => {
	expect(source).toContain('title="Archive chat"');
	expect(source).toMatch(/imported && onHideImported/);
	// Archive stays for real chats only.
	expect(source).toMatch(/onDeleteChat && !imported/);
});

it("warms nothing up for an imported thread: it has no server copy", () => {
	const hover = chatRow.slice(chatRow.indexOf("onPointerEnter"));
	expect(hover.slice(0, 120)).toContain("if (imported) return;");
	expect(chatRow).toMatch(/onPointerDown=\{\(\) => \{\s*if \(!imported\)/);
});
