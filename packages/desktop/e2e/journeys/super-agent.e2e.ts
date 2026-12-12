import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

// A person's reports, fixed by pull request #328
// (https://github.com/y-times-y/ytimesy/pull/328): a new project without its
// Super agent, and a Super agent that did not see the project's running threads.

/** Waits up to 15 s for a ready Super agent row naming this project. */
async function superAgentRowFor(app: Desktop, name: string) {
	let rows = await app.superAgentRows();
	for (
		let i = 0;
		i < 30 && !rows.some((row) => row.text.includes(name) && !row.pending);
		i++
	) {
		await delay(500);
		rows = await app.superAgentRows();
	}
	return {
		found: rows.some((row) => row.text.includes(name) && !row.pending),
		rows,
	};
}

test("a person adds a project with New project, Open a folder: its Super agent row appears without a reload", () =>
	journey(
		context,
		"super-agent-row",
		async (app) => {
			const project = await app.addProjectFromFolder();
			expect(project.name).toBe("shop-app");
			const { found, rows } = await superAgentRowFor(app, "shop-app");
			expect(found, `Super agent rows: ${JSON.stringify(rows)}`).toBe(true);
		},
		{ repos: ["shop-app"] },
	));

test("a person adds a folder in a new chat's folder picker and sends: the folder's project and its Super agent row appear without a reload", () =>
	journey(
		context,
		"super-agent-row-composer",
		async (app) => {
			const chat = await app.startChatInAddedFolder("Set up the linter");
			await app.waitForReply(chat.chatId, "Set up the linter");
			const { found, rows } = await superAgentRowFor(app, "shop-app");
			expect(
				found,
				`15 s after the first message the Super agent rows are ${JSON.stringify(rows)}`,
			).toBe(true);
		},
		{ repos: ["shop-app"] },
	));

test("two threads in a project, one running: the Super agent's thread listing names both and marks the running one", () =>
	journey(
		context,
		"super-agent-threads",
		async (app) => {
			const project = await app.addProjectFromFolder();
			// They were reading a thread of their cloud project, then start two
			// threads on this computer in the new project's folder.
			await app.openThread(await app.threadByTitle("Thread 1"));
			const done = await app.startChat("Write the release notes", {
				folder: "shop-app",
			});
			await app.waitForReply(done.chatId, "Write the release notes");
			const release = app.model.hold("Migrate the database");
			const running = await app.startChat("Migrate the database", {
				folder: "shop-app",
			});
			await app.waitForState(running.chatId, "running", 30_000);

			// The Super agent's model asks its `threads` tool once, then answers.
			app.model.script = (request) =>
				request.lastUser.includes("What is going on")
					? request.toolsSince === 0
						? { tool: { name: "threads", input: {} } }
						: { text: "Super agent: here is the project." }
					: undefined;
			await app.openSuperAgent(project.id);
			await app.send("What is going on in this project?");
			const asked = Date.now();
			const answer = () =>
				app.model.requests.find(
					(r) => r.lastUser.includes("What is going on") && r.sawToolResult,
				);
			while (Date.now() - asked < 60_000 && !answer()) await delay(500);
			const listing = answer()?.lastToolResult ?? "";
			release();
			expect(listing, "the threads tool answered").not.toBe("");
			const line = (id: string) =>
				listing.split("\n").find((l) => l.includes(`(id ${id})`)) ?? "";
			expect(
				line(done.chatId),
				`the listing names the finished thread: ${listing}`,
			).not.toBe("");
			expect(
				line(running.chatId),
				`the listing names the running thread: ${listing}`,
			).toContain("[working]");
			expect(line(done.chatId)).not.toContain("[working]");
		},
		{ repos: ["shop-app"] },
	));
