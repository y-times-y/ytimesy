import {
	MOD_API_VERSION,
	MOD_CAPABILITY_LABELS,
	MOD_EVENTS,
	MOD_SLOT_TYPES,
} from "./mod-manifest";
import { UI_CONTROLS, UI_REGIONS, UI_TOKENS } from "./ui-regions";

/**
 * The guide the Customize chat's agent reads: `AGENTS.md` at the top of the
 * mods folder, and the built-in skill under `.agents/skills/` (picked up like
 * any repository skill). Generated from the pinned lists, so it never names a
 * region or token the app does not have. The app rewrites both files when
 * they change; the person's own files are never touched.
 */

const SKILL_PATH = ".agents/skills/customize-ytimesy/SKILL.md";

function regionTable() {
	return Object.entries(UI_REGIONS)
		.map(([name, what]) => `| \`[data-slot="${name}"]\` | ${what} |`)
		.join("\n");
}

function controlTable() {
	return Object.entries(UI_CONTROLS)
		.map(([name, what]) => `| \`[data-control="${name}"]\` | ${what} |`)
		.join("\n");
}

function tokenTable() {
	return Object.entries(UI_TOKENS)
		.map(([name, what]) => `| \`${name}\` | ${what} |`)
		.join("\n");
}

const STYLES_SECTION = `## User styles

A user style is a CSS file in \`styles/\` (for example \`styles/compact.css\`). Every \`.css\` file there is added to the app's page, in name order, and reloads the moment it is saved.

Target only the stable hooks below. Class names and markup change every day; these do not.

### Regions

| Selector | What it is |
| --- | --- |
${regionTable()}

### Controls

Single controls inside the regions. Style them, hide them, or move them.

| Selector | What it is |
| --- | --- |
${controlTable()}

Moving controls: where controls share a row, CSS \`order\` moves them.
- The new-chat composer's toolbar is one row: everything is order 0 at the left, free room is order 1, Stop and Send are order 2 at the right. Model picker next to Send: \`[data-control="model-picker"] { order: 2; }\`. Send first: \`[data-control="send"] { order: -1; }\`.
- In an open chat the composer is a grid with areas \`attach input harness fast send\` on \`[data-control="composer-box"]\`; reorder with \`grid-template-areas\` there (keep every area name).
- A thread row's title, meta and actions sit in \`[data-slot="thread-row"]\`; hide a badge with \`[data-control="thread-badge"][data-meta="model"] { display: none; }\`.
- Right-panel tabs carry \`data-tab\` (\`files\`, \`diff\`, \`terminal\`, ...), so one tab can be styled or hidden.

### Tokens

Set these on \`:root\` (or on a region). Unset, each keeps the built-in look.

| Variable | What it changes |
| --- | --- |
${tokenTable()}

### Example

\`\`\`css
/* styles/compact.css */
:root {
	--app-row-height: 26px;
	--app-font-size: 12px;
}
[data-slot="sidebar"] {
	--app-sidebar-bg: #0d1117;
}
\`\`\``;

const RULES_SECTION = `## Rules

- Write only inside this folder. Never edit the app itself.
- One change per request; keep files small and readable.
- Each of your turns is saved as one version, so the person can undo it from Settings, Mods.
- If something breaks, the app goes back to the last working version by itself.`;

/** Sections the mod API adds (tier B) and the plugin API (tier C). */
export type GuideSection = { readonly title: string; readonly body: string };

export function modsGuideFiles(extra: readonly GuideSection[] = []) {
	const sections = [
		STYLES_SECTION,
		...extra.map((section) => `## ${section.title}\n\n${section.body}`),
		RULES_SECTION,
	].join("\n\n");
	const agents = `# Customizations for ytimesy

This folder holds the person's changes to the ytimesy app. The app watches it and applies every saved file live. Read \`${SKILL_PATH}\` completely before changing anything.

${RULES_SECTION}
`;
	const skill = `---
name: customize-ytimesy
description: How to change the ytimesy app for the person: user styles (CSS on stable regions and tokens), and mods. Read before writing anything in this folder.
---

# Customize ytimesy

${sections}
`;
	return [
		{ path: "AGENTS.md", text: agents },
		{ path: SKILL_PATH, text: skill },
	];
}

const SLOT_HELP: Record<(typeof MOD_SLOT_TYPES)[number], string> = {
	"panel.tab": "A tab in the right panel showing `entry` (an HTML file).",
	"sidebar.section":
		"A titled section in the sidebar showing `entry`, sized to its content (400 px at most).",
	"composer.action":
		"A button next to the message box; a click is an `action` event `{ slot }` in `main`.",
	"composer.command":
		"A slash command `/name`; running it is a `command` event `{ name, argument }` in `main`.",
	"message.action":
		"A button on each finished reply; a click is an `action` event `{ slot, message: { id, text } }` in `main`.",
	"status.item":
		"Short text next to the model picker, set from `main` with `ytimesy.status.set(slotId, text)` (40 characters).",
	theme:
		"A CSS file (`entry`) added to the app's page: use the regions and tokens above.",
	part: "Draws a built-in part its own way (`part`, `entry`, `mode`): see Parts below.",
};

/** The mod API (tier B) for the guide: manifest, slots, capabilities, the frame API and an example. */
export const MOD_API_SECTIONS: readonly GuideSection[] = [
	{
		title: "Mods",
		body: `A mod is a folder here with a \`mod.json\`. Its pages and code run in a sandboxed frame with no network and no access to the app, except through \`window.ytimesy\`, and only for the capabilities its manifest lists. The folder name must equal the mod's \`id\`. Saving a file reloads the mod at once.

### mod.json

\`\`\`json
{
	"id": "pr-checklist",
	"name": "PR checklist",
	"version": "1.0.0",
	"api": ${MOD_API_VERSION},
	"description": "One line.",
	"capabilities": ["storage"],
	"net": [],
	"main": "main.js",
	"events": [],
	"slots": [{ "type": "panel.tab", "id": "list", "title": "Checklist", "entry": "panel.html" }]
}
\`\`\`

- \`api\` is ${MOD_API_VERSION} (1 still loads; parts need 2). \`main\` is needed by actions, commands, status items and events.
- Paths are relative to the mod's folder. A page may use \`<script src="x.js">\` and \`<link rel="stylesheet" href="x.css">\` for its own files; nothing loads from the web.

### Slots

| type | what it is |
| --- | --- |
${MOD_SLOT_TYPES.map((type) => `| \`${type}\` | ${SLOT_HELP[type]} |`).join("\n")}

### Capabilities

Ask only for what the mod needs; the person sees this list before installing.

| capability | allows |
| --- | --- |
${Object.entries(MOD_CAPABILITY_LABELS)
	.map(([name, label]) => `| \`${name}\` | ${label} |`)
	.join("\n")}

### window.ytimesy (every call returns a promise; a refused call rejects with the reason)

- \`ytimesy.chat.read()\`: \`{ chatId, title, messages: [{ role, text, usage? }] }\` (chat.read)
- \`ytimesy.composer.insert(text)\` (composer.insert)
- \`ytimesy.chat.send(text)\`: asks the person first; \`{ sent }\` (chat.send)
- \`ytimesy.storage.get(key)\`, \`.set(key, value)\`, \`.remove(key)\`: strings, 256 KB per mod (storage)
- \`ytimesy.net.fetch(url, { method, headers, body })\`: https to a host in \`net\`, after the person allows it once; \`{ status, text }\` (net)
- \`ytimesy.status.set(slotId, text)\`
- \`ytimesy.on(name, handler)\`: in \`main\` only. Turn events, when listed in \`events\`: ${MOD_EVENTS.map((event) => `\`${event}\``).join(", ")} (\`turn.finished\` carries \`{ chatId, usage }\`). Always delivered: \`command\` and \`action\` for the mod's own slots.

### Safety net

- A mod that throws while loading, or three times in a minute, goes back to its last working version by itself.
- Catch errors from refused calls; an uncaught one counts as a crash.
- Keep pages light: they share the app's window.`,
	},
	{
		title: "Parts: draw a built-in part your own way",
		body: `A \`part\` slot (api 2) draws one of the app's own parts instead of the built-in one. The page runs in the same sandbox as any mod page. The app hands it the data it shows, and the page asks the app to open things; it never reaches the app directly.

| part | what it draws | needs | input (\`ytimesy.part.onInput\`) |
| --- | --- | --- | --- |
| \`thread-list\` | The sidebar's thread rows (search, filter and the + button stay) | \`threads.read\` | \`{ selectedId, threads: [{ id, title, project, status, updatedAt, pinned, selected, model, branch }] }\` (status: \`needs-you\`, \`working\`, \`done\`) |
| \`new-thread\` | The new-thread screen above the composer | none (\`threads.read\` adds \`recent\`) | \`{ project, recent? }\` |
| \`file-viewer\` | Preview of files by extension (\`"extensions": ["csv"]\`); Code still opens the editor | \`files.read\` | \`{ path, name, extension, text, truncated }\` |
| \`diff\` | One changed file's diff in Changes | \`files.read\` | \`{ path, change, additions, deletions, hunks: [{ oldStart, newStart, lines: [{ kind: "add" \\| "del" \\| "ctx", text, oldNumber, newNumber }] }], truncated }\` |
| \`code-block\` | Code blocks of a language in replies (\`"languages": ["mermaid"]\`) | none | \`{ language, code }\` |

\`\`\`json
{ "type": "part", "id": "list", "title": "Focus list", "part": "thread-list", "entry": "list.html", "mode": "replace" }
\`\`\`

- \`mode\`: \`"replace"\` (default) hides the built-in part once your page has loaded; \`"decorate"\` keeps it and shows your page above it.
- Your page gets the input once it loads and again on every change: \`ytimesy.part.onInput((input) => draw(input))\`. Draw everything from it; keep no copy that can go stale.
- App actions: \`ytimesy.app.openThread(id)\` (threads.read), \`ytimesy.app.openFile(path)\` (files.read), \`ytimesy.threads.list()\` (threads.read), \`ytimesy.composer.insert(text)\` (composer.insert).
- The person picks which mod draws each part in Settings, Mods (Built-in is always there). Until they pick, the first mod that offers it draws it.
- If your page throws or does not load in 10 seconds, the built-in part shows again at once, with its state kept. Safe mode turns every part off.
- Size: a page is as tall as its content (thread list and diff up to 2000 px, code blocks 800, new thread 720); a file viewer fills the panel, so make your page scroll itself (\`html, body { height: 100% }\`).
- Use the theme tokens (\`var(--app-text)\`, \`var(--app-accent)\`, ...) so the part matches the app.
- The composer can't be replaced: it owns the draft, attachments, mentions, commands, the model and Send, and typing must stay in the page itself. Add composer actions or commands instead.`,
	},
];

/** Full-access plugins (tier C, desktop only): written only when the person asks for one. */
export const PLUGIN_API_SECTIONS: readonly GuideSection[] = [
	{
		title: "Full-access plugins (desktop only)",
		body: `Write a plugin only when the person asks for something a mod cannot do: a tool for the agent, a hook on turns, or a local service. A plugin is Node code with full access to this computer. It runs in a process of its own, and only after the person turns on "Allow full-access plugins" in Settings, Mods and allows that plugin. Say so in your answer.

\`mod.json\`:

\`\`\`json
{ "id": "test-runner", "name": "Test runner", "version": "1.0.0", "api": ${MOD_API_VERSION}, "kind": "plugin", "node": "plugin.js", "description": "One line." }
\`\`\`

\`plugin.js\` (CommonJS):

\`\`\`js
exports.activate = (ytimesy) => {
	ytimesy.tools.register({
		name: "run_tests", // lower case, digits and underscores
		description: "What the agent gets from it.",
		inputSchema: { type: "object", properties: {} },
		run: async (input, context) => "text for the agent", // context.cwd: the chat's folder
	});
	ytimesy.hooks.on("turn.finished", ({ chatId, outcome }) => {});
};
\`\`\`

- Hooks: \`turn.started\` \`{ chatId }\`, \`turn.finished\` \`{ chatId, outcome }\`.
- The agent sees a tool as \`plugin_<id>_<name>\`.
- Limits: start in 10 s, a tool answers in 120 s, a hook in 5 s. A plugin that crashes or hangs is stopped; the app and the other plugins keep running.
- Use only Node's built-in modules; there is no npm install here.`,
	},
];
