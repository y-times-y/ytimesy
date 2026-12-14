import {
	MOD_API_VERSION,
	MOD_CAPABILITY_LABELS,
	MOD_EVENTS,
	MOD_ICONS,
	MOD_SLOT_TYPES,
} from "./mod-manifest";
import { UI_REGIONS, UI_TOKENS } from "./ui-regions";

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

### Tokens

Set these on \`:root\` (or on a region). Unset, each keeps the built-in look.

| Variable | What it changes |
| --- | --- |
${tokenTable()}

### While the agent works

While a turn runs in the open chat, the page's root has \`data-agent-turn="running"\`, so a style can react with CSS alone:

\`\`\`css
:root[data-agent-turn="running"] [data-slot="composer"] { box-shadow: 0 0 0 1px var(--app-accent); }
\`\`\`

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
	background:
		"A page (`entry`) drawn behind the whole app: seen, never clicked. One at a time. Pair it with a `theme` that makes the regions see-through (for example `--app-bg: transparent`).",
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

- \`api\` must be ${MOD_API_VERSION}. \`main\` is needed by actions, commands, status items and events.
- A button slot (\`composer.action\`, \`message.action\`) may set \`"icon"\` to one of ${MOD_ICONS.map((icon) => `\`${icon}\``).join(", ")}.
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

- \`ytimesy.chat.read()\`: \`{ chatId, title, messages: [{ role, text, usage? }], tools: [{ turn, name, status, target?, additions?, deletions? }] }\` (chat.read; \`tools\` are the agent's tool calls, \`turn\` the index of the person's message that began them)
- \`ytimesy.composer.insert(text)\` (composer.insert)
- \`ytimesy.chat.send(text)\`: asks the person first; \`{ sent }\` (chat.send)
- \`ytimesy.storage.get(key)\`, \`.set(key, value)\`, \`.remove(key)\`: strings, 256 KB per mod (storage)
- \`ytimesy.net.fetch(url, { method, headers, body })\`: https to a host in \`net\`, after the person allows it once; \`{ status, text }\` (net)
- \`ytimesy.status.set(slotId, text)\`
- \`ytimesy.on(name, handler)\`: turn events, when listed in \`events\`, reach \`main\` and the mod's pages: ${MOD_EVENTS.map((event) => `\`${event}\``).join(", ")} (\`turn.finished\` carries \`{ chatId, usage }\`). Always delivered to \`main\`: \`command\` and \`action\` for the mod's own slots. Every frame hears \`theme\`.
- Theme: every page gets the app's live \`--app-*\` tokens as CSS variables (colours, fonts, and any extra \`--app-*\` a style sets on \`:root\`), so \`color: var(--app-accent)\` follows the person's theme. \`ytimesy.on("theme", tokens => ...)\` hears each change (for a canvas).

### Safety net

- A mod that throws while loading, or three times in a minute, goes back to its last working version by itself.
- Catch errors from refused calls; an uncaught one counts as a crash.
- Keep pages light: they share the app's window.`,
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
