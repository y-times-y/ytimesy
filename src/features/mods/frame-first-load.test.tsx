import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { loadModBuiltins, MOD_SHADERS_PATH } from "#/domain/mod-builtins";
import { loadMod } from "#/domain/mod-registry";
import { ModFrame } from "./mod-host";
import { SurfaceFrame } from "./mod-surface-frame";

/**
 * Chrome often never paints a sandboxed frame whose document is replaced a
 * moment after an empty one: a scene with the built-in shaders stayed blank
 * the first time it was turned on. The frame comes only with its real document.
 */
it("a page that needs a built-in file has no frame until the file is there", async () => {
	const page = `<script src="${MOD_SHADERS_PATH}"></script>`;
	const mod = loadMod({
		folder: "scene",
		files: {
			"mod.json": JSON.stringify({
				id: "scene",
				name: "Scene",
				version: "1.0.0",
				api: 2,
				slots: [
					{
						type: "background",
						id: "scene",
						title: "Scene",
						entry: "scene.html",
					},
				],
			}),
			"scene.html": page,
		},
	});
	if (!mod?.ok) throw new Error("The mod did not load.");
	const frames = () => [
		renderToStaticMarkup(
			<ModFrame mod={mod} kind="page" entry="scene.html" title="Scene" />,
		),
		renderToStaticMarkup(
			<SurfaceFrame
				mod={mod}
				entry="scene.html"
				title="Scene"
				slotKey="scene:scene"
			/>,
		),
	];
	expect(frames()).toEqual(["", ""]);
	await loadModBuiltins(page);
	for (const html of frames()) {
		expect(html).toContain("<iframe");
		expect(html).toContain("ytimesyShaders");
	}
});
