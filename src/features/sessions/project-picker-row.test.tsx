import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PickerRow } from "./project-picker";

const row = (
	project?: { localFolderId?: string | null },
	fullName = "acme/api",
) => ({
	fullName,
	selected: false,
	project,
});

describe("a project picker row", () => {
	it("shows a GitHub repository with its owner", () => {
		const html = renderToStaticMarkup(
			<PickerRow row={row()} disabled={false} onChoose={() => {}} />,
		);
		expect(html).toContain("<strong>api</strong>");
		expect(html).toContain("<small>acme</small>");
		expect(html).not.toContain("lucide-folder");
	});
	it("shows a folder on this computer as a folder, not a repository", () => {
		const html = renderToStaticMarkup(
			<PickerRow
				row={row({ localFolderId: "f1" }, "my-notes")}
				disabled={false}
				onChoose={() => {}}
			/>,
		);
		expect(html).toContain("<strong>my-notes</strong>");
		expect(html).toContain("<small>Folder</small>");
		expect(html).toContain("lucide-folder");
	});
});
