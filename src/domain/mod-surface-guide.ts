import { MOD_PAGE_ICONS, type SurfaceSlotType } from "./mod-surface-slots";

/**
 * The guide's part on the API 2 surfaces (mod-surface-slots.ts), for the
 * Customize chat's agent (mods-guide.ts).
 */
export const SURFACE_SLOT_HELP: Record<SurfaceSlotType, string> = {
	"reply.block":
		'Draws a block of the agent\'s replies as a live view (`entry`, sized to its content, 560 px at most). Exactly one of `fence` ("chart" for ```chart) or `directive` ("kanban" for :::kanban), and `hint`: one line telling the agent what to write inside.',
	page: `A full page with an entry in the left sidebar, shown in place of the chat (\`entry\`). Optional \`icon\`: ${MOD_PAGE_ICONS.map((icon) => `"${icon}"`).join(", ")}.`,
	"command.palette":
		'A row in the command palette (Cmd+K). Optional `shortcut` like "mod+shift+u" (Shift or Alt needed; one the app uses is dropped). Running it is an `action` event `{ slot }` in `main`.',
	"thread.badge":
		"Short text on thread rows in the sidebar, set from `main` with `ytimesy.threads.badge(...)`. Needs `threads.read`.",
	"thread.action":
		"An entry in a thread row's menu; a click is an `action` event `{ slot, thread: { id, title } }` in `main`.",
	"selection.action":
		"An action shown when text in a message is selected; a click is an `action` event `{ slot, selection: { text, messageId, role } }` in `main`.",
	overlay:
		"A small floating card above the app (`entry`, bottom right, 360 x 480 px at most). It never blocks the app, and the person can close it. Shown at start; `ytimesy.overlay.show(slotId)` and `.hide(slotId)` from any of the mod's frames.",
	"composer.menu":
		"An entry in the message box's mod menu; a click is an `action` event `{ slot }` in `main`.",
};

export const SURFACE_GUIDE = {
	api: [
		"- `ytimesy.block`: in a reply block's page only, `{ via, name, text, attributes, key }`. `text` is what the agent wrote inside the block; `attributes` are a directive's `{key=\"value\"}`; `key` stays the same across reloads (use it to keep state with `storage`).",
		"- `ytimesy.badge.set(pageSlotId, count)`: the count on the page's sidebar entry (0 hides it).",
		"- `ytimesy.threads.list()`: `[{ id, title, project, status, updatedAt }]`, status `working`, `needs-you` or `idle` (threads.read)",
		"- `ytimesy.threads.superAgents()`: the Super agents section's rows, `[{ id, title, project, status, selected }]`, status `working`, `needs-you` or `done`. `badge` and `app.openThread` take their ids too, so a mod that hides or groups projects can do it for both lists (threads.read)",
		"- `ytimesy.threads.badge(slotId, threadId, text, tone)`: 16 characters at most, empty clears; tone `neutral`, `accent`, `success`, `warning` or `danger` (threads.read)",
		"- `ytimesy.overlay.show(slotId)`, `.hide(slotId)`",
	].join("\n"),
	sections: `### Reply blocks

When the person's mods draw a block, the agent is told so in one line built from \`hint\`, and writes it like this:

\`\`\`\`markdown
\`\`\`chart
{"type": "bar", "labels": ["Mon", "Tue"], "series": [{"name": "Builds", "values": [4, 7]}]}
\`\`\`

:::checklist{title="Release"}
- Tag the version
- Write the notes
:::
\`\`\`\`

- The block's page reads \`ytimesy.block.text\` and draws it; it should draw a calm message for text it cannot read, never throw.
- Until the block loads, and if it crashes, the reply shows the block's text as written. A crash here never turns the mod off.
- Frames mount when the block scrolls near the screen and unmount far away: keep state in \`storage\` under \`ytimesy.block.key\`, not in memory.

### Pages and overlays

- A page fills the main area: lay it out for widths from 480 px to 1200 px, with its own padding.
- An overlay is small and quiet: one card, a clear purpose, no sound.`,
};
