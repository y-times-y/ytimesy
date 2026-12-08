// Peeks at the app on --port: its page text tail and its chat/helper list; with --send <chatId> <model> it sends "Reply with exactly: ok" as a wake would and prints the app's answer.
import { parseArgs } from "node:util";
import { attachTo } from "./e2e-real-lib";

const { values } = parseArgs({
	options: {
		port: { type: "string", default: "19530" },
		send: { type: "string" },
		open: { type: "string" },
		model: { type: "string", default: "local/codex/gpt-6.2-sol" },
	},
});
const c = await attachTo(Number(values.port));
if (values.open) {
	const origin = await c.eval<string>("location.origin", false);
	await c.send("Page.navigate", { url: `${origin}/thread/${values.open}` });
	await new Promise((resolve) => setTimeout(resolve, 6000));
}
console.log(
	(await c.eval<string>("document.body.innerText.slice(-1500)", false)).replace(
		/\n+/g,
		" | ",
	),
);
console.log(
	await c.eval<string>(
		"window.ytimesyDesktop.chats.list().then(l=>JSON.stringify({chats:(l.chats||[]).map(e=>e.id+':'+e.state), helpers:(l.helpers||[]).map(h=>h.role+':'+h.taskState+':'+(h.note||'')+(h.interrupted?':interrupted':'')+':'+h.title)}))",
	),
);
if (values.send)
	console.log(
		await c.eval<string>(
			`window.ytimesyDesktop.chats.send({chatId:${JSON.stringify(values.send)}, text:"Reply with exactly: ok", modelId:${JSON.stringify(values.model)}, clientTurnId: crypto.randomUUID(), messageId: crypto.randomUUID()}).then(r=>JSON.stringify(r))`,
		),
	);
process.exit(0);
