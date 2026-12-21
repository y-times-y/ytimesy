/**
 * What the example scene's own page must hold once it has drawn (read from
 * inside its frame, not from a picture): the deep-sea gradient stops on the
 * base layer, the cyan depth overlay, and a 2D canvas with light and particles
 * on it. A flat or empty scene fails each of these. Used by the scene journey
 * where a screenshot of a sandboxed frame is not reliable (a Linux runner
 * under xvfb); the Mac journey also checks the pixels.
 */
export type SceneLayers = {
	/** getComputedStyle(#sea).backgroundImage */
	sea: string;
	/** getComputedStyle(#depth).backgroundImage */
	depth: string;
	canvasWidth: number;
	canvasHeight: number;
	/** Of `sampled` points of the 2D canvas, how many are not transparent. */
	painted: number;
	sampled: number;
};

const SEA_STOPS = ["rgb(26, 166, 200)", "rgb(10, 92, 154)", "rgb(4, 26, 46)"];
const DEPTH_TOP = "rgba(0, 215, 225, 0.8)";
/** Light shafts and 90 particles leave a clear share of the canvas painted. */
const MIN_PAINTED = 12;

/** What is wrong with the scene, one plain line each; empty when it is the deep sea, drawn. */
export function sceneLayerProblems(layers: SceneLayers): string[] {
	const problems: string[] = [];
	for (const stop of SEA_STOPS)
		if (!layers.sea.includes(stop))
			problems.push(`the base gradient lacks ${stop}: ${layers.sea || "none"}`);
	if (!layers.depth.includes(DEPTH_TOP))
		problems.push(
			`the depth overlay lacks ${DEPTH_TOP}: ${layers.depth || "none"}`,
		);
	if (layers.canvasWidth <= 0 || layers.canvasHeight <= 0)
		problems.push("the canvas has no size");
	else if (layers.painted < MIN_PAINTED)
		problems.push(
			`the canvas is empty: ${layers.painted} of ${layers.sampled} points painted`,
		);
	return problems;
}

/** The expression that reads those layers inside the scene's frame. */
export const SCENE_LAYERS_EXPRESSION = `(() => {
	const image = (id) => { const e = document.getElementById(id); return e ? getComputedStyle(e).backgroundImage : ""; };
	const canvas = document.getElementById("fx");
	const width = canvas ? canvas.width : 0, height = canvas ? canvas.height : 0;
	let painted = 0, sampled = 0;
	const context = canvas && width > 0 && height > 0 ? canvas.getContext("2d") : null;
	if (context) for (let x = 0; x < 30; x++) for (let y = 0; y < 20; y++) {
		sampled++;
		if (context.getImageData(Math.floor((x + 0.5) * width / 30), Math.floor((y + 0.5) * height / 20), 1, 1).data[3] > 0) painted++;
	}
	return { sea: image("sea"), depth: image("depth"), canvasWidth: width, canvasHeight: height, painted, sampled };
})()`;
