import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

type Row = Record<string, unknown>;

/** Ollama's API as 0.32 answers it: one model with tools, one that only embeds. */
export async function startOllama() {
	const chats: Row[] = [];
	const server = createServer(async (request, response) => {
		let body = "";
		for await (const part of request) body += part;
		if (request.url === "/api/tags") {
			response.end(
				JSON.stringify({
					models: [
						{
							name: "qwen3-coder:30b",
							details: { context_length: 262_144 },
							capabilities: ["completion", "tools"],
						},
						{
							name: "nomic-embed-text:latest",
							details: { context_length: 2_048 },
							capabilities: ["embedding"],
						},
					],
				}),
			);
			return;
		}
		if (request.url !== "/api/chat") {
			response.statusCode = 404;
			response.end("{}");
			return;
		}
		const chat = JSON.parse(body) as Row;
		chats.push(chat);
		const messages = chat.messages as { role: string; content: string }[];
		const asked =
			messages.findLast((row) => row.role === "user")?.content ?? "";
		const used = messages.at(-1)?.role === "tool";
		const line = (row: Row) => response.write(`${JSON.stringify(row)}\n`);
		if (!used && /bash tool|list the files/i.test(asked))
			line({
				message: {
					role: "assistant",
					content: "",
					tool_calls: [
						{ function: { name: "bash", arguments: { command: "ls" } } },
					],
				},
			});
		else line({ message: { role: "assistant", content: "Done on this Mac." } });
		line({
			done: true,
			done_reason: "stop",
			prompt_eval_count: 9_000,
			eval_count: 12,
		});
		response.end();
	});
	const listen = (port: number) =>
		new Promise<void>((ready) => server.listen(port, "127.0.0.1", ready));
	await listen(0);
	return {
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
		chats,
		stop: () =>
			new Promise<void>((done) => {
				server.close(() => done());
				server.closeAllConnections();
			}),
	};
}
