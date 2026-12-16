import { SURFACE_EXAMPLE_MODS } from "./surface-examples";

/**
 * Example mods shown in Settings, Mods: each is real, small and readable, so
 * a person can add it as is or ask the Customize chat to change it. They use
 * only the public mod API (mod-manifest.ts, mod-frame.ts).
 */
export type ExampleMod = {
	readonly id: string;
	readonly name: string;
	/** One short line for the gallery. */
	readonly line: string;
	readonly files: Readonly<Record<string, string>>;
};

const manifest = (value: Record<string, unknown>) =>
	`${JSON.stringify({ version: "1.0.0", api: 1, ...value }, null, 2)}\n`;

const prChecklist: ExampleMod = {
	id: "pr-checklist",
	name: "PR checklist",
	line: "A right-panel tab to tick off before you open a pull request.",
	files: {
		"mod.json": manifest({
			id: "pr-checklist",
			name: "PR checklist",
			description: "Tick off the usual checks before opening a pull request.",
			capabilities: ["storage"],
			slots: [
				{
					type: "panel.tab",
					id: "list",
					title: "Checklist",
					entry: "panel.html",
				},
			],
		}),
		"panel.html": `<h3 style="margin:0 0 8px;font-size:13px">Before the pull request</h3>
<ul id="items" style="list-style:none;margin:0;padding:0"></ul>
<script>
const ITEMS = ["Tests pass locally", "New code has tests", "No debug output left", "Docs and changelog updated", "Screenshots for UI changes", "Branch is up to date with main"];
const list = document.getElementById("items");
const draw = async () => {
	const done = JSON.parse((await ytimesy.storage.get("done")) || "[]");
	list.innerHTML = "";
	for (const item of ITEMS) {
		const row = document.createElement("li");
		row.innerHTML = '<label style="display:flex;gap:8px;padding:4px 0;cursor:pointer"><input type="checkbox"><span></span></label>';
		const box = row.querySelector("input");
		box.checked = done.includes(item);
		row.querySelector("span").textContent = item;
		box.onchange = async () => {
			const next = box.checked ? [...done, item] : done.filter((d) => d !== item);
			await ytimesy.storage.set("done", JSON.stringify(next));
			draw();
		};
		list.append(row);
	}
};
draw();
</script>
`,
	},
};

const turnCost: ExampleMod = {
	id: "turn-cost",
	name: "Cost per turn",
	line: "Shows what the last turn used and took, by the model picker.",
	files: {
		"mod.json": manifest({
			id: "turn-cost",
			name: "Cost per turn",
			description:
				"Tokens, cost and time of the last turn, by the model picker.",
			main: "main.js",
			events: ["turn.started", "turn.finished"],
			slots: [{ type: "status.item", id: "cost", title: "Last turn" }],
		}),
		"main.js": `const short = (n) => (n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n));
let started = 0;
ytimesy.on("turn.started", () => {
	started = Date.now();
});
ytimesy.on("turn.finished", ({ usage }) => {
	const parts = [];
	if (started) parts.push(((Date.now() - started) / 1000).toFixed(1) + " s");
	if (usage) parts.push(short((usage.inputTokens || 0) + (usage.outputTokens || 0)) + " tok");
	if (usage && typeof usage.costUsd === "number") parts.push("$" + usage.costUsd.toFixed(4));
	ytimesy.status.set("cost", parts.length ? "Last turn " + parts.join(" · ") : "");
});
`,
	},
};

const summarize: ExampleMod = {
	id: "summarize-chat",
	name: "Summarize this chat",
	line: "A button on each reply that asks for a summary of the chat so far.",
	files: {
		"mod.json": manifest({
			id: "summarize-chat",
			name: "Summarize this chat",
			description: "Puts a summary request in the message box.",
			capabilities: ["chat.read", "composer.insert"],
			main: "main.js",
			slots: [
				{
					type: "message.action",
					id: "summarize",
					title: "Summarize this chat",
				},
			],
		}),
		"main.js": `ytimesy.on("action", async () => {
	const chat = await ytimesy.chat.read();
	const asked = chat ? chat.messages.filter((m) => m.role === "user").length : 0;
	await ytimesy.composer.insert("Summarize this chat so far (" + asked + " requests): what was decided, what changed, what is still open. Five bullets at most.");
});
`,
	},
};

const standup: ExampleMod = {
	id: "standup",
	name: "Standup",
	line: "Type /standup for a standup note from this chat.",
	files: {
		"mod.json": manifest({
			id: "standup",
			name: "Standup",
			description: "A /standup command that drafts a standup note.",
			capabilities: ["chat.read", "composer.insert"],
			main: "main.js",
			slots: [
				{
					type: "composer.command",
					id: "standup",
					name: "standup",
					title: "Standup note",
				},
			],
		}),
		"main.js": `ytimesy.on("command", async () => {
	const chat = await ytimesy.chat.read();
	const asks = chat ? chat.messages.filter((m) => m.role === "user").slice(-3).map((m) => "- " + m.text.split("\\n")[0].slice(0, 80)) : [];
	await ytimesy.composer.insert(["Write my standup from this chat. Yesterday, today, blockers; one line each.", "", "What I asked for recently:", ...asks].join("\\n"));
});
`,
	},
};

const compactSidebar: ExampleMod = {
	id: "compact-sidebar",
	name: "Compact sidebar",
	line: "Tighter rows and smaller text, so more threads fit.",
	files: {
		"mod.json": manifest({
			id: "compact-sidebar",
			name: "Compact sidebar",
			description: "Tighter sidebar rows.",
			slots: [
				{
					type: "theme",
					id: "theme",
					title: "Compact sidebar",
					entry: "theme.css",
				},
			],
		}),
		"theme.css": `[data-slot="sidebar"] {
	--app-row-height: 26px;
	--app-font-size: 12px;
	--app-gap: 6px;
	--list-row-height-tall: 34px;
}
`,
	},
};

const calmLight: ExampleMod = {
	id: "calm-light",
	name: "Calm light",
	line: "A warm light theme: paper tones, soft shadows, quiet code colours.",
	files: {
		"mod.json": manifest({
			api: 2,
			id: "calm-light",
			name: "Calm light",
			description: "A warm, quiet light theme.",
			slots: [
				{
					type: "theme",
					id: "theme",
					title: "Calm light",
					entry: "theme.css",
					scheme: "light",
				},
			],
		}),
		"theme.css": `/* Two base colours set every neutral; the rest is accent, code and terminal. */
:root {
	--app-canvas: #f7f5f0;
	--app-ink: #26241f;
	--app-accent: #2d6a62;
	--app-radius: 7px;
	--app-radius-lg: 12px;
	--app-shadow: 0 12px 32px rgba(38, 36, 31, 0.12), 0 1px 3px rgba(38, 36, 31, 0.08);

	--app-code-bg: #efece4;
	--app-code-text: #2b2925;
	--app-code-comment: #8a857a;
	--app-code-keyword: #a3374a;
	--app-code-string: #3f6b2a;
	--app-code-number: #9a5b13;
	--app-code-function: #2d5f8f;
	--app-code-type: #7a4fa0;
	--app-code-variable: #6b4a2f;

	--app-terminal-bg: #f2efe8;
	--app-terminal-text: #2b2925;
	--app-ansi-1: #a3374a;
	--app-ansi-2: #3f6b2a;
	--app-ansi-3: #9a5b13;
	--app-ansi-4: #2d5f8f;
	--app-ansi-5: #7a4fa0;
	--app-ansi-6: #2d6a62;
}
`,
	},
};

const tokenUsage: ExampleMod = {
	id: "token-usage",
	name: "Token usage",
	line: "A right-panel tab with tokens per turn for the open chat.",
	files: {
		"mod.json": manifest({
			id: "token-usage",
			name: "Token usage",
			description: "Tokens per turn of the open chat.",
			capabilities: ["chat.read"],
			slots: [
				{
					type: "panel.tab",
					id: "usage",
					title: "Tokens",
					entry: "panel.html",
				},
			],
		}),
		"panel.html": `<style>table{width:100%;border-collapse:collapse}td,th{padding:4px 0;text-align:left;font-weight:400}td+td,th+th{text-align:right;font-variant-numeric:tabular-nums}th{color:var(--app-text-muted)}</style>
<table><thead><tr><th>Turn</th><th>In</th><th>Out</th></tr></thead><tbody id="rows"></tbody></table>
<p id="total" style="color:var(--app-text-muted)"></p>
<script>
const draw = async () => {
	const chat = await ytimesy.chat.read();
	const turns = chat ? chat.messages.filter((m) => m.role === "user") : [];
	let input = 0, output = 0;
	document.getElementById("rows").innerHTML = turns.map((m, i) => {
		const u = m.usage || {};
		input += u.inputTokens || 0; output += u.outputTokens || 0;
		return "<tr><td>" + (i + 1) + "</td><td>" + (u.inputTokens ?? "-") + "</td><td>" + (u.outputTokens ?? "-") + "</td></tr>";
	}).join("");
	document.getElementById("total").textContent = turns.length ? "Total: " + input + " in, " + output + " out" : "No turns yet.";
};
draw();
setInterval(draw, 4000);
</script>
`,
	},
};

const askForTests: ExampleMod = {
	id: "ask-for-tests",
	name: "Ask for tests",
	line: "A composer button that asks the agent to test its last change.",
	files: {
		"mod.json": manifest({
			id: "ask-for-tests",
			name: "Ask for tests",
			description: "Sends a request for tests, after you confirm.",
			capabilities: ["chat.send"],
			main: "main.js",
			slots: [{ type: "composer.action", id: "tests", title: "Ask for tests" }],
		}),
		"main.js": `ytimesy.on("action", async () => {
	await ytimesy.chat.send("Write tests for the change you just made, run them, and tell me what failed.");
});
`,
	},
};

const githubStatus: ExampleMod = {
	id: "github-status",
	name: "GitHub status",
	line: "A sidebar line that says when GitHub has an incident.",
	files: {
		"mod.json": manifest({
			id: "github-status",
			name: "GitHub status",
			description: "GitHub's status in the sidebar.",
			capabilities: ["net"],
			net: ["www.githubstatus.com"],
			slots: [
				{
					type: "sidebar.section",
					id: "status",
					title: "GitHub",
					entry: "status.html",
				},
			],
		}),
		"status.html": `<p id="line" style="margin:0;color:var(--app-text-muted)">Checking…</p>
<script>
const check = async () => {
	try {
		const answer = await ytimesy.net.fetch("https://www.githubstatus.com/api/v2/status.json");
		const status = JSON.parse(answer.text).status;
		document.getElementById("line").textContent = status.description;
	} catch (error) {
		document.getElementById("line").textContent = "Status unknown";
	}
};
check();
setInterval(check, 5 * 60 * 1000);
</script>
`,
	},
};

export const EXAMPLE_MODS: readonly ExampleMod[] = [
	prChecklist,
	turnCost,
	summarize,
	standup,
	compactSidebar,
	calmLight,
	tokenUsage,
	askForTests,
	githubStatus,
	...SURFACE_EXAMPLE_MODS,
];
