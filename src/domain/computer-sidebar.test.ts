import { describe, expect, it } from "vitest";
import {
	type ComputerListAnswer,
	computerListEntries,
	computerThreadRows,
} from "./computer-sidebar";
import { localThreadRows } from "./local-thread-list";

const computer = { id: "device-1", name: "Studio Mac" };
const row = (
	id: string,
	over: Partial<ComputerListAnswer["rows"][number]> = {},
): ComputerListAnswer["rows"][number] => ({
	id,
	title: `Chat ${id}`,
	state: "idle",
	updatedAt: 1_765_000_000_000,
	group: "shop-app",
	...over,
});
const list = (
	rows: ComputerListAnswer["rows"],
	over: Partial<ComputerListAnswer> = {},
): ComputerListAnswer => ({ rows, groups: [], folders: [], ...over });

describe("a computer's chats in the web sidebar", () => {
	it("are the desktop's own thread rows: the same function draws both", () => {
		const answer = list([row("a"), row("b", { state: "running" })]);
		const web = computerThreadRows(computer, answer);
		// What the app on that computer builds from the same chats (its folder is a path there).
		const desktop = localThreadRows(
			computerListEntries(answer).map((entry) => ({
				...entry,
				folder: `/Users/het/code/${entry.folder}`,
			})),
		);
		expect(web.map((r) => r.chat.id)).toEqual(desktop.map((r) => r.chat.id));
		expect(web.map((r) => r.chat.title)).toEqual(
			desktop.map((r) => r.chat.title),
		);
		expect(web.map((r) => r.chat.turnStatus)).toEqual(["completed", "running"]);
		expect(web.map((r) => r.project.name)).toEqual(["shop-app", "shop-app"]);
	});

	it("say which computer holds them, so the laptop mark and a click reach that computer", () => {
		const [first] = computerThreadRows(computer, list([row("a")]));
		expect(first?.chat).toMatchObject({
			deviceId: "device-1",
			computerName: "Studio Mac",
			executionPlace: "device",
			localOnly: true,
		});
	});

	it("keep a chat with no folder under the computer's name", () => {
		const [first] = computerThreadRows(
			computer,
			list([row("a", { group: undefined })]),
		);
		expect(first?.project.name).toBe("Studio Mac");
	});

	it("keep the model a chat names and where an imported one began; a chat with no title is untitled", () => {
		const [first] = computerThreadRows(
			computer,
			list([
				row("a", {
					title: null,
					model: "claude-x",
					importedFrom: "Claude Code",
				}),
			]),
		);
		expect(first?.chat.title).toBe("Untitled session");
		expect(first?.chat.listedModelId).toBe("claude-x");
		expect(first?.chat.sourceLabel).toBe("Claude Code");
	});

	it("date a row by the computer's time", () => {
		const [first] = computerThreadRows(computer, list([row("a")]));
		expect(first?.chat.updatedAt).toBe(
			new Date(1_765_000_000_000).toISOString(),
		);
	});
});
