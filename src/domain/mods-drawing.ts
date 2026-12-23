/**
 * Everything there is to draw with, as facts: first in the mods guide, and in
 * what the page's `inspect` says about the app (that reaches apps whose built-in
 * guide is older). Which to use is the agent's choice.
 */
export const DRAWING_SECTION = `## What you have to draw with

All of this is there for you, for any request; use what you want.

- **Dithering shader**, built in, moving, on the GPU. In a mod's page: \`<script src="ytimesy/shaders.js"></script>\`, then \`ytimesyShaders.mount(element, "dithering", { colorBack, colorFront, shape, type, size, speed })\` (see "Scenes and pixel art").
- **Your own drawing** in a mod's page: canvas 2D, WebGL and WebGL2 with your own shaders, inline SVG, CSS (see "What the sandbox allows").
- **Scenes** behind the whole app (a \`background\` mod) or behind one region (its \`background-image\`) (see "Behind a region or the whole app").
- **Pixel art** from SVG, a small canvas or CSS alone (see "Pixel art in CSS, SVG and canvas").
- **Fonts**: any font embedded as a \`data:\` URL, for the whole app or one region (see "Themes").
- **Colour and shape**: two base colours that set every neutral, a light look, corners, shadows, code and terminal colours, the logo's five facets (see "Themes").
- **Motion**: CSS animation, and pages that react to \`message.sent\`, \`turn.started\` and \`turn.finished\` (see "While the agent works"; events are in "window.ytimesy").
- **Parts**: your own thread list, new-thread screen, file viewer, diff or code block (see "Parts").
- **New places**: panels, sidebar sections, full pages, overlays, blocks in replies (see "Slots").`;
