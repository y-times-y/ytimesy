import { describe, expect, it } from "vitest";
import {
	SCENE_LAYERS_EXPRESSION,
	type SceneLayers,
	sceneLayerProblems,
} from "./mod-scene-check";
import { SHADER_EXAMPLE_FILES } from "./mod-shader-example";

const drawn: SceneLayers = {
	sea: "linear-gradient(rgb(26, 166, 200) 0%, rgb(10, 92, 154) 50%, rgb(4, 26, 46) 100%)",
	depth:
		"linear-gradient(rgba(0, 215, 225, 0.8) 0%, rgba(0, 120, 200, 0.35) 45%, rgba(0, 10, 50, 0.7) 100%)",
	canvasWidth: 1360,
	canvasHeight: 880,
	painted: 140,
	sampled: 600,
};

describe("the scene layer check", () => {
	it("passes the deep sea as it is drawn", () => {
		expect(sceneLayerProblems(drawn)).toEqual([]);
	});

	it("fails a flat white scene, a missing overlay and an empty canvas", () => {
		const flat = { ...drawn, sea: "none", depth: "none", painted: 0 };
		const problems = sceneLayerProblems(flat);
		expect(problems.length).toBe(5);
		expect(sceneLayerProblems({ ...drawn, depth: "none" })).toHaveLength(1);
		expect(sceneLayerProblems({ ...drawn, painted: 3 })).toHaveLength(1);
		expect(
			sceneLayerProblems({ ...drawn, canvasWidth: 0, painted: 0 }),
		).toEqual(["the canvas has no size"]);
	});

	it("names the colours the example page really uses", () => {
		const page = SHADER_EXAMPLE_FILES["scene.html"] ?? "";
		for (const hex of ["#1aa6c8", "#0a5c9a", "#041a2e"])
			expect(page).toContain(hex);
		expect(page).toContain("rgba(0, 215, 225, 0.8)");
		expect(SCENE_LAYERS_EXPRESSION).toContain('"fx"');
	});
});
