import type { ExampleMod } from "./examples";
import chartHtml from "./examples/charts/chart.html?raw";
import checklistHtml from "./examples/checklist/checklist.html?raw";
import focusTimerMain from "./examples/focus-timer/main.js?raw";
import focusTimerHtml from "./examples/focus-timer/timer.html?raw";
import notebookHtml from "./examples/notebook/page.html?raw";
import promptTemplatesMain from "./examples/prompt-templates/main.js?raw";
import quoteSelectionMain from "./examples/quote-selection/main.js?raw";
import reviewShortcutsMain from "./examples/review-shortcuts/main.js?raw";
import staleThreadsMain from "./examples/stale-threads/main.js?raw";
import threadReferenceMain from "./examples/thread-reference/main.js?raw";

/**
 * Example mods for the API 2 surfaces (mod-surface-slots.ts), one or more
 * per surface, shown in Settings, Mods beside the others. Their files live
 * in examples/<id>/ so they read as the plain HTML and JavaScript they are.
 */

const manifest = (value: Record<string, unknown>) =>
	`${JSON.stringify({ version: "1.0.0", api: 2, ...value }, null, 2)}\n`;

const charts: ExampleMod = {
	id: "charts",
	name: "Charts",
	line: "Bar and line charts drawn right inside the agent's replies.",
	files: {
		"mod.json": manifest({
			id: "charts",
			name: "Charts",
			description:
				"Draws ```chart blocks in replies as charts, with a table view.",
			slots: [
				{
					type: "reply.block",
					id: "chart",
					title: "Chart",
					entry: "chart.html",
					fence: "chart",
					hint: 'JSON {"type":"bar" or "line","title","unit","labels":[...],"series":[{"name","values":[...]}]}, at most 4 series',
				},
			],
		}),
		"chart.html": chartHtml,
	},
};

const checklist: ExampleMod = {
	id: "checklist",
	name: "Checklists",
	line: "Steps in a reply become a checklist you can tick off.",
	files: {
		"mod.json": manifest({
			id: "checklist",
			name: "Checklists",
			description:
				"Draws :::checklist blocks in replies as checklists that remember what you ticked.",
			capabilities: ["storage"],
			slots: [
				{
					type: "reply.block",
					id: "checklist",
					title: "Checklist",
					entry: "checklist.html",
					directive: "checklist",
					hint: 'steps for the person to do, one "- step" per line; optional {title="..."}',
				},
			],
		}),
		"checklist.html": checklistHtml,
	},
};

const notebook: ExampleMod = {
	id: "notebook",
	name: "Notebook",
	line: "A notes page in the sidebar; open to-dos show as its count.",
	files: {
		"mod.json": manifest({
			id: "notebook",
			name: "Notebook",
			description:
				"Notes beside your chats, with open to-dos counted in the sidebar.",
			capabilities: ["storage"],
			slots: [
				{
					type: "page",
					id: "notebook",
					title: "Notebook",
					entry: "page.html",
					icon: "notebook",
				},
			],
		}),
		"page.html": notebookHtml,
	},
};

const reviewShortcuts: ExampleMod = {
	id: "review-shortcuts",
	name: "Review shortcuts",
	line: "Ask for a review or a plan from the command palette, or a key.",
	files: {
		"mod.json": manifest({
			id: "review-shortcuts",
			name: "Review shortcuts",
			description:
				"Command palette entries that put a review or plan request in the message box.",
			capabilities: ["composer.insert"],
			main: "main.js",
			slots: [
				{
					type: "command.palette",
					id: "review",
					title: "Ask for a code review",
					shortcut: "mod+shift+e",
				},
				{
					type: "command.palette",
					id: "plan",
					title: "Ask for a plan first",
					shortcut: "mod+shift+l",
				},
			],
		}),
		"main.js": reviewShortcutsMain,
	},
};

const staleThreads: ExampleMod = {
	id: "stale-threads",
	name: "Stale threads",
	line: "Marks threads nobody touched in two days or more.",
	files: {
		"mod.json": manifest({
			id: "stale-threads",
			name: "Stale threads",
			description: "A badge on idle threads: how long since anything happened.",
			capabilities: ["threads.read"],
			main: "main.js",
			events: ["turn.finished"],
			slots: [{ type: "thread.badge", id: "stale", title: "Stale" }],
		}),
		"main.js": staleThreadsMain,
	},
};

const threadReference: ExampleMod = {
	id: "thread-reference",
	name: "Reference a thread",
	line: "From a thread's menu, point this chat's agent at it.",
	files: {
		"mod.json": manifest({
			id: "thread-reference",
			name: "Reference a thread",
			description:
				"A thread menu entry that asks the agent to build on that thread.",
			capabilities: ["composer.insert"],
			main: "main.js",
			slots: [
				{
					type: "thread.action",
					id: "reference",
					title: "Reference in message",
				},
			],
		}),
		"main.js": threadReferenceMain,
	},
};

const quoteSelection: ExampleMod = {
	id: "quote-selection",
	name: "Quote and explain",
	line: "Select text in a reply to quote it or ask for a simpler take.",
	files: {
		"mod.json": manifest({
			id: "quote-selection",
			name: "Quote and explain",
			description: "Actions on selected text: quote it, or ask to explain it.",
			capabilities: ["composer.insert"],
			main: "main.js",
			slots: [
				{ type: "selection.action", id: "quote", title: "Quote" },
				{ type: "selection.action", id: "explain", title: "Explain simply" },
			],
		}),
		"main.js": quoteSelectionMain,
	},
};

const focusTimer: ExampleMod = {
	id: "focus-timer",
	name: "Focus timer",
	line: "A small floating timer for focused work; close it any time.",
	files: {
		"mod.json": manifest({
			id: "focus-timer",
			name: "Focus timer",
			description:
				"A 25 or 50 minute focus timer in a corner, back from the command palette.",
			capabilities: ["storage"],
			main: "main.js",
			slots: [
				{ type: "overlay", id: "timer", title: "Focus", entry: "timer.html" },
				{ type: "command.palette", id: "show", title: "Show focus timer" },
			],
		}),
		"main.js": focusTimerMain,
		"timer.html": focusTimerHtml,
	},
};

const promptTemplates: ExampleMod = {
	id: "prompt-templates",
	name: "Prompt templates",
	line: "Bug report, feature and refactor outlines from the message box.",
	files: {
		"mod.json": manifest({
			id: "prompt-templates",
			name: "Prompt templates",
			description:
				"Message box menu entries that fill in a structured request.",
			capabilities: ["composer.insert"],
			main: "main.js",
			slots: [
				{ type: "composer.menu", id: "bug", title: "Bug report" },
				{ type: "composer.menu", id: "feature", title: "Feature request" },
				{ type: "composer.menu", id: "refactor", title: "Refactor plan" },
			],
		}),
		"main.js": promptTemplatesMain,
	},
};

export const SURFACE_EXAMPLE_MODS: readonly ExampleMod[] = [
	charts,
	checklist,
	notebook,
	reviewShortcuts,
	staleThreads,
	threadReference,
	quoteSelection,
	focusTimer,
	promptTemplates,
];
