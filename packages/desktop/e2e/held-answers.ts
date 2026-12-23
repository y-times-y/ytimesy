/**
 * Holds the server's answers to the page, as a slow server would, and lets
 * them land one at a time: a late answer must not change what the person chose
 * meanwhile.
 */
import type { Desktop } from "./harness";

type Paused = { requestId: string; request: { url: string } };

export async function holdAnswers(app: Desktop) {
	const held: { requestId: string; body: string }[] = [];
	let holding = true;
	const pass = (requestId: string) =>
		app.c.send("Fetch.continueRequest", { requestId }).catch(() => undefined);
	app.c.on("Fetch.requestPaused", async (paused: Paused) => {
		if (!holding) return void pass(paused.requestId);
		const answer = (await app.c
			.send("Fetch.getResponseBody", { requestId: paused.requestId })
			.catch(() => null)) as { body: string; base64Encoded: boolean } | null;
		if (!answer) return void pass(paused.requestId);
		const body = answer.base64Encoded
			? Buffer.from(answer.body, "base64").toString("utf8")
			: answer.body;
		if (holding) held.push({ requestId: paused.requestId, body });
		else void pass(paused.requestId);
	});
	await app.c.send("Fetch.enable", {
		patterns: [{ urlPattern: "*/_serverFn/*", requestStage: "Response" }],
	});
	return {
		count: () => held.length,
		/** Lets the oldest answer (or the newest) with these words in it land (any, without words); its first characters, or null. */
		async landNext(words?: RegExp, newest = false) {
			const fits = (answer: { body: string }) =>
				!words || words.test(answer.body);
			const at = newest ? held.findLastIndex(fits) : held.findIndex(fits);
			const [answer] = at < 0 ? [] : held.splice(at, 1);
			if (!answer) return null;
			await pass(answer.requestId);
			return answer.body.slice(0, 160);
		},
		/** Everything held lands, and nothing is held any more. */
		async landAll() {
			holding = false;
			for (const answer of held.splice(0)) await pass(answer.requestId);
		},
		async stop() {
			await this.landAll();
			await app.c.send("Fetch.disable").catch(() => undefined);
		},
	};
}
