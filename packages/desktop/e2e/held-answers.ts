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

type Answer = {
	path: string;
	status: number;
	headers: { name: string; value: string }[];
	body: string;
};

/**
 * Remembers the server's empty, idle answers for a chat (its record before the
 * first send) and gives the page such an answer again, late: the next read of
 * that chat that reaches the server gets it. `said` is what the server itself
 * answered to that read.
 */
export async function lateEmptyRecord(app: Desktop) {
	const empty: Answer[] = [];
	const said: string[] = [];
	let armedFor: string | null = null;
	type Response = Paused & {
		responseStatusCode?: number;
		responseHeaders?: { name: string; value: string }[];
	};
	app.c.on("Fetch.requestPaused", async (paused: Response) => {
		const { requestId } = paused;
		const pass = () =>
			app.c.send("Fetch.continueRequest", { requestId }).catch(() => undefined);
		const url = new URL(paused.request.url);
		const got = (await app.c
			.send("Fetch.getResponseBody", { requestId })
			.catch(() => null)) as { body: string; base64Encoded: boolean } | null;
		if (!got) return void pass();
		const body = got.base64Encoded
			? Buffer.from(got.body, "base64").toString("utf8")
			: got.body;
		const chatId = armedFor;
		if (chatId && decodeURIComponent(url.search).includes(chatId)) {
			const late = empty.findLast(
				(answer) =>
					answer.path === url.pathname && answer.body.includes(chatId),
			);
			if (late) {
				armedFor = null;
				said.push(`${paused.responseStatusCode} ${body.slice(0, 400)}`);
				await app.c
					.send("Fetch.fulfillRequest", {
						requestId,
						responseCode: late.status,
						responseHeaders: late.headers,
						body: Buffer.from(late.body, "utf8").toString("base64"),
					})
					.catch(() => undefined);
				return;
			}
		}
		if (
			body.includes("queuedCount") &&
			body.includes("turnStatus") &&
			!body.includes("userMessage")
		)
			empty.push({
				path: url.pathname,
				status: paused.responseStatusCode ?? 200,
				headers: (paused.responseHeaders ?? []).filter(
					({ name }) => !/^content-(encoding|length)$/i.test(name),
				),
				body,
			});
		void pass();
	});
	await app.c.send("Fetch.enable", {
		patterns: [{ urlPattern: "*/_serverFn/*", requestStage: "Response" }],
	});
	return {
		said,
		knows: (chatId: string) =>
			empty.some((answer) => answer.body.includes(chatId)),
		/** Arms the next read of this chat; returns whether it got the late answer. */
		giveNext(chatId: string) {
			armedFor = chatId;
			return () => armedFor === null;
		},
		stop: () => app.c.send("Fetch.disable").catch(() => undefined),
	};
}
