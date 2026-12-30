import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { startOllama } from "../local-model-server";
import { waitUntil } from "../mods";

const context = inject("e2e");

const replied = (app: Desktop, text: string) =>
	waitUntil(
		() =>
			app.c.eval<boolean>(
				`document.querySelector('[data-role=log], main')?.innerText.includes(${JSON.stringify(text)}) ?? false`,
				false,
			),
		text,
	);

async function openLocalModels(app: Desktop) {
	await app.openSidebar();
	await app.c.eval(
		"document.querySelector('[data-slot=sidebar] button.sidebar-account')?.click()",
		false,
	);
	await waitUntil(
		() =>
			app.c.eval<boolean>(
				`(() => { const tab = [...document.querySelectorAll('.settings-nav button')].find(b => /this computer/i.test(b.textContent)); tab?.click(); return Boolean(document.querySelector('[data-kind="local-models"]')); })()`,
				false,
			),
		"the Local models row",
	);
	await app.c.eval(
		`document.querySelector('[data-kind="local-models"] button').click()`,
		false,
	);
}

test("a model of the person's own Ollama is found, works in a chat with tools, and nothing of that chat goes to a provider", async () => {
	const ollama = await startOllama();
	try {
		await journey(
			context,
			"local-model",
			async (app) => {
				await app.addProjectFromFolder();
				// A plan's or key's model stays what a new chat starts on.
				expect(await app.composerModel()).not.toContain("qwen3");
				const sent = app.model.requests.length;
				const chat = await app.startChat("Please list the files here.", {
					source: "ollama",
				});
				expect(chat.model).toBe("qwen3-coder:30b");
				await replied(app, "Done on this Mac.");
				await app.waitForState(chat.chatId, "idle");
				await app.shot("local-model-chat");
				const turn = ollama.chats.filter((row) =>
					JSON.stringify(row).includes("list the files here"),
				);
				expect(turn.length).toBeGreaterThanOrEqual(2);
				expect(turn[0]).toMatchObject({
					model: "qwen3-coder:30b",
					options: { num_ctx: 32_768 },
				});
				// Nothing else runs on the person's one graphics chip: no summary of
				// a chat that has just begun, no suggestion, no Super agent.
				expect(ollama.chats.length, "requests to Ollama").toBe(2);
				// The tool ran in the project's folder and its result went back.
				expect(turn.at(-1)?.messages).toContainEqual(
					expect.objectContaining({ role: "tool", tool_name: "bash" }),
				);
				expect(
					app.model.requests
						.slice(sent)
						.filter((row) =>
							JSON.stringify(row).includes("list the files here"),
						),
					"requests to a provider",
				).toEqual([]);

				await openLocalModels(app);
				await app.c.eval(
					`document.querySelector('[data-local-model] button').click()`,
					false,
				);
				await waitUntil(
					() =>
						app.c.eval<boolean>(
							`document.querySelector('[data-local-model]')?.innerText.includes('Works') ?? false`,
							false,
						),
					"the test says it works",
				);
				await app.c.eval(
					`document.querySelector('[data-kind="local-server"]').scrollIntoView({ block: 'end' })`,
					false,
				);
				await app.shot("local-model-settings");
				await app.reload();

				await ollama.stop();
				await app.openThread(chat.chatId);
				await app.send("And again.");
				await replied(app, "Ollama is not running. Start it, then send again.");
				await app.shot("local-model-stopped");
			},
			{
				repos: ["web-app"],
				env: () => ({
					YTIMESY_DEV_MODEL_SERVERS: JSON.stringify({ ollama: ollama.url }),
				}),
			},
		);
	} finally {
		await ollama.stop().catch(() => undefined);
	}
});
