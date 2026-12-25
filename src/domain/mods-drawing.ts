/** The guide's scene drawn as print: a whole mod page, run as it stands by mod-shaders-dither.browser.test.ts. */
export const DITHER_EXAMPLE = `<body style="margin:0"><div id="art" style="position:fixed;inset:0"></div>
<script src="ytimesy/shaders.js"></script>
<script>
const scene = document.createElement("canvas"), c = scene.getContext("2d");
let flash = 0;
ytimesy.on("message.sent", () => { flash = 1; });
function draw(t) {
	const w = (scene.width = innerWidth), h = (scene.height = innerHeight), x = w * (0.5 + 0.35 * Math.sin(t / 4000));
	const light = c.createRadialGradient(x, h * 0.35, 0, x, h * 0.35, w * (0.45 + flash * 0.4));
	light.addColorStop(0, "#fff"); light.addColorStop(0.12, "#bbb"); light.addColorStop(1, "#000");
	c.fillStyle = light; c.fillRect(0, 0, w, h);
	for (let i = 1; i < 4; i++) { // ridges, each nearer and darker
		c.fillStyle = "rgba(0,0,0," + (0.35 + i * 0.2) + ")"; c.beginPath(); c.moveTo(0, h);
		for (let px = 0; px <= w + 20; px += 20) c.lineTo(px, h * (0.4 + i * 0.13) + Math.sin(px / (90 * i) + i * 2 + t / 9000) * 40);
		c.lineTo(w, h); c.fill();
	}
	flash *= 0.95;
	if (!matchMedia("(prefers-reduced-motion: reduce)").matches) requestAnimationFrame(draw);
}
draw(0);
ytimesyShaders.dither(scene, document.getElementById("art"), { colors: ["#14213d", "#e76f51", "#fdf0d5"], size: 2 });
</script></body>`;

/**
 * Why and with what to draw: first in the mods guide, and in what the page's
 * `inspect` says about the app (that reaches apps whose built-in guide is
 * older). Reasons and facts; which to use is the agent's choice.
 */
export const DRAWING_SECTION = `## What you have to draw with

"Turn yourself into X" asks for the whole window to become that world. The person hopes to be surprised, and to show it to someone. New colours with a small picture in a corner is what they undo. What they keep is a scene from edge to edge that moves and reacts, with type, shapes and icons from the same world. A small request (calmer, bigger text, move a panel) stays small.

What makes a world look made, and not like a stock wallpaper, is one medium carried through everything: a print, an engraving, a pixel game, a film. The subject painted smoothly and realistically is its weakest version. Dither and halftone are the strongest medium you have here:

- Two or three colours and crisp dots turn simple shapes and light into a striking print. The dots hide that the drawing is simple and give depth without detail, so a few gradients and outlines are enough.
- It stays sharp at any size, moves cheaply on the GPU, and leaves solid calm areas where text reads well.
- It is the screentone of a comic, a planet in print, a city at night, fog, water. A world with a medium of its own (watercolour, paper, a blueprint) is right in that one.

Your tools, for any request:

- **Dither your own scene**: draw light and shapes in greys on any 2D or WebGL canvas, and \`ytimesyShaders.dither(sourceCanvas, targetElement, { colors, size, type })\` prints it every frame. \`colors\`: 2 to 4, from the scene's dark to its light; \`size\`: a dot in pixels; \`type\`: 2x2, 4x4, 8x8 or halftone (round printed dots). A whole \`background\` page (list \`message.sent\` in \`events\`):

\`\`\`html
${DITHER_EXAMPLE}
\`\`\`

- **Ready-made dither patterns** (waves, swirls, a sphere): \`ytimesyShaders.mount(element, "dithering", { colorBack, colorFront, shape, type, size, speed })\` (see "Scenes and pixel art").
- **Your own drawing** in a mod's page: canvas 2D, WebGL and WebGL2 with your own shaders, inline SVG, CSS (see "What the sandbox allows").
- **Scenes** behind the whole app (a \`background\` mod) or behind one region (its \`background-image\`); they show where the layers above are see-through (see "Behind a region or the whole app").
- **Pixel art** from SVG, a small canvas or CSS alone (see "Pixel art in CSS, SVG and canvas").
- **Fonts**: any font embedded as a \`data:\` URL, for the whole app or one region (see "Themes").
- **Colour and shape**: two base colours that set every neutral, a light look, corners, shadows, code and terminal colours, the logo's five facets (see "Themes").
- **Motion and reactions**: CSS animation, and scenes that react. A mod's page hears \`message.sent\` (the person sent a message), \`turn.started\` (an agent began working) and \`turn.finished\` (it is done) once its \`mod.json\` lists them in \`events\`; a style sees \`data-agent-turn="running"\` on the page's root while the open chat works (see "While the agent works"; the calls are in "window.ytimesy").
- **Parts**: your own thread list, new-thread screen, file viewer, diff or code block (see "Parts").
- **New places**: panels, sidebar sections, full pages, overlays, blocks in replies (see "Slots").`;
