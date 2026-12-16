import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

// The owner's report: in a chat on This computer two writer helpers did their
// work (each committed in its worktree) and then their turns ended with "The
// run could not save its latest progress. Check the workspace and connection
// before retrying." A writer's report read its sibling writer's patch from the
// server's database, which a computer has not. Two writers at once finish,
// and their reports reach the lead as finished.

const BRIEF = "WRITER-BRIEF";
const SAVE_FAILURE = "could not save its latest progress";

test("two writer helpers on this computer that commit their work both finish and report, with no save failure", () =>
	journey(
		context,
		"writer-helpers-save",
		async (app) => {
			await app.addProjectFromFolder();
			const ask = "Split the work between two writers";
			const writer = (name: string) => ({
				tool: {
					name: "agent",
					input: {
						role: "writer",
						title: `Write file ${name}`,
						brief: `${BRIEF} ${name}: add notes-${name}.txt and commit it.`,
					},
				},
			});
			app.model.script = (request) => {
				const brief = request.lastUser.match(
					new RegExp(`${BRIEF} ([AB]):`),
				)?.[1];
				if (brief && !request.lastUser.includes(ask)) {
					if (request.toolsSince === 0)
						return {
							tool: {
								name: "bash",
								input: {
									command: `echo ${brief} > notes-${brief}.txt && git add notes-${brief}.txt && git -c user.name=t -c user.email=t@example.com commit -qm "notes ${brief}" && git log --oneline -1`,
								},
							},
						};
					return { text: `Writer ${brief} done: notes-${brief}.txt committed` };
				}
				if (!request.lastUser.includes(ask)) return undefined;
				if (request.toolsSince === 0) return writer("A");
				if (request.toolsSince === 1) return writer("B");
				return undefined;
			};
			const { chatId } = await app.startChat(ask);
			await app.waitForReply(chatId, ask, 90_000);

			// Both writers report to the lead.
			const reports = () =>
				app.model.requests
					.map((request) => request.lastUser)
					.filter((text) =>
						/Agent [^\n(]+ \(writer\) (finished|failed):/.test(text),
					);
			const end = Date.now() + 120_000;
			while (Date.now() < end) {
				const text = reports().join("\n");
				if (
					(text.includes("Writer A done") || text.includes(SAVE_FAILURE)) &&
					(text.includes("Writer B done") || /failed:[\s\S]*failed:/.test(text))
				)
					break;
				await delay(1000);
			}
			await delay(2000);
			await app.waitForState(chatId, "idle", 60_000).catch(() => undefined);

			const wrong: string[] = [];
			const told = reports().join("\n---\n");
			if (told.includes(SAVE_FAILURE))
				wrong.push(
					`a writer's turn ended with a save failure: ${told.slice(0, 600)}`,
				);
			for (const name of ["A", "B"])
				if (!told.includes(`Writer ${name} done`))
					wrong.push(`writer ${name}'s report never reached the lead`);
			if (/\(writer\) failed:/.test(told))
				wrong.push("a writer reported failed");
			const { toasts, pageErrors } = await app.problems();
			if (toasts.length) wrong.push(`toasts: ${toasts.join(" | ")}`);
			if (pageErrors.length)
				wrong.push(`page errors: ${pageErrors.join(" | ")}`);
			expect(wrong).toEqual([]);
		},
		{ repos: ["notes-app"] },
	));
