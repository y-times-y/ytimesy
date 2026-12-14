import type { ExampleMod } from "./examples";
import chartHtml from "./examples/charts/chart.html?raw";
import checklistHtml from "./examples/checklist/checklist.html?raw";
import notebookHtml from "./examples/notebook/page.html?raw";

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

export const SURFACE_EXAMPLE_MODS: readonly ExampleMod[] = [
	charts,
	checklist,
	notebook,
];
