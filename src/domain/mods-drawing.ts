/**
 * Everything there is to draw with, as facts: first in the mods guide, and in
 * what the page's `inspect` says about the app (that reaches apps whose built-in
 * guide is older). Which to use is the agent's choice.
 */
export const DRAWING_SECTION = `## What you have to draw with

All of this is there for you, for any request; use what you want.

When someone asks for the whole app to become something, first write yourself a short art brief in your own ideas (scene, type, shapes, icons, motion, how it reacts), then build all of it and look at it before you finish. A small request stays small.

- **Dithering shader**, built in, moving, on the GPU. In a mod's page: \`<script src="ytimesy/shaders.js"></script>\`, then \`ytimesyShaders.mount(element, "dithering", { colorBack, colorFront, shape, type, size, speed })\` (see "Scenes and pixel art").
- **Your own drawing** in a mod's page: canvas 2D, WebGL and WebGL2 with your own shaders, inline SVG, CSS (see "What the sandbox allows").
- **Scenes** behind the whole app (a \`background\` mod) or behind one region (its \`background-image\`) (see "Behind a region or the whole app").
- **Pixel art** from SVG, a small canvas or CSS alone (see "Pixel art in CSS, SVG and canvas").
- **Fonts**: any font embedded as a \`data:\` URL, for the whole app or one region (see "Themes").
- **Colour and shape**: two base colours that set every neutral, a light look, corners, shadows, code and terminal colours, the logo's five facets (see "Themes").
- **Motion and reactions**: CSS animation, and scenes that react. A mod's page hears \`message.sent\` (the person sent a message), \`turn.started\` (an agent began working) and \`turn.finished\` (it is done) once its \`mod.json\` lists them in \`events\`; a style sees \`data-agent-turn="running"\` on the page's root while the open chat works (see "While the agent works"; the calls are in "window.ytimesy").
- **Parts**: your own thread list, new-thread screen, file viewer, diff or code block (see "Parts").
- **New places**: panels, sidebar sections, full pages, overlays, blocks in replies (see "Slots").`;
