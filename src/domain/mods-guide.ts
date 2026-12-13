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
