import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

// The owner's report: in a chat on This computer every helper the agent
// started from run_code failed with "The argument 'filename' must be a file
// URL object, file URL string, or absolute path string. Received undefined"
// (run_code's QuickJS could not start inside the desktop's CommonJS runner
// bundle). Helpers started from run_code (two at once) and with the `agent`
// tool directly both start, run and report back.

const BRIEF = "HELPER-BRIEF";
const HELPER_REPLY = "Helper report: nothing to change";

test("a chat on this computer starts helpers from run_code (two at once) and directly; they run and report back", () =>
	journey(
		context,
		"subagents-here",
		async (app) => {
			await app.addProjectFromFolder();
			const ask = "Look around with two helpers";
			const results: { tool: string; result: string }[] = [];
			app.model.script = (request) => {
				// A helper's own turn: its brief is its whole request.
				if (request.lastUser.includes(BRIEF) && !request.lastUser.includes(ask))
					return { text: HELPER_REPLY };
				if (!request.lastUser.includes(ask)) return undefined;
				if (request.toolsSince === 0)
					return {
						tool: {
							name: "run_code",
							input: {
								code: `return await Promise.all(["Read the readme", "Read the package"].map(title => tools.agent({ role: "researcher", title, brief: "${BRIEF}: " + title + ". Report in one line." })));`,
							},
						},
					};
				if (request.toolsSince === 1) {
					results.push({ tool: "run_code", result: request.lastToolResult });
					return {
						tool: {
							name: "agent",
							input: {
								role: "researcher",
								title: "Read the tests",
								brief: `${BRIEF}: Read the tests. Report in one line.`,
							},
						},
					};
				}
				if (request.toolsSince === 2)
					results.push({ tool: "agent", result: request.lastToolResult });
				return undefined;
			};
			const { chatId } = await app.startChat(ask);
			await app.waitForReply(chatId, ask, 90_000);

			const wrong: string[] = [];
			const offered = app.model.requestsFor(ask)[0]?.tools ?? [];
			for (const name of ["run_code", "agent"])
				if (!offered.includes(name))
					wrong.push(
						`the chat was not offered ${name} (${offered.join(", ")})`,
					);
			for (const { tool, result } of results)
				if (/must be a file URL|Received undefined|"ok":\s*false/.test(result))
					wrong.push(`${tool} failed: ${result.slice(0, 400)}`);
			if (results.length !== 2)
				wrong.push(`${results.length} of 2 calls came back`);

			// The three helpers start, run and report back.
			const end = Date.now() + 60_000;
			let helpers = 0;
			while (Date.now() < end) {
				helpers = app.model.requests.filter(
					(request) =>
						request.lastUser.includes(BRIEF) && !request.lastUser.includes(ask),
				).length;
				const reported = app.model.requests.some((request) =>
					request.lastUser.includes(HELPER_REPLY),
				);
				if (helpers >= 3 && reported) break;
				await delay(500);
			}
			if (helpers < 3) wrong.push(`${helpers} of 3 helpers ran`);
			if (
				!app.model.requests.some((request) =>
					request.lastUser.includes(HELPER_REPLY),
				)
			)
				wrong.push("no helper's report reached the chat");
			await app
				.waitForState(chatId, "idle", 60_000)
				.catch((error: Error) => wrong.push(error.message));
			const { toasts, pageErrors } = await app.problems();
			if (toasts.length) wrong.push(`toasts: ${toasts.join(" | ")}`);
			if (pageErrors.length)
				wrong.push(`page errors: ${pageErrors.join(" | ")}`);
			expect(wrong).toEqual([]);
		},
		{ repos: ["helpers-app"] },
	));
