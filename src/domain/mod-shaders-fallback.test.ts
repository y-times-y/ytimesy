import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { SHADER_HELP } from "./mod-shader-help";
import { MOD_SHADERS_SOURCE } from "./mod-shaders-bundle";

type Mounted = { dispose(): void; fallback: boolean };
type Shaders = {
	names: string[];
	defaults(name: string): Record<string, unknown>;
	mount(el: unknown, name: string, params?: object): Mounted;
};

/** The bundle run in a bare context whose canvas has (or lacks) WebGL. */
function load(getContext: () => unknown) {
	const context: Record<string, unknown> = {
		document: {
			createElement: () => ({ getContext, style: {} }),
		},
	};
	context.globalThis = context;
	runInNewContext(MOD_SHADERS_SOURCE, context);
	return context.ytimesyShaders as Shaders;
}
const element = () => ({
	style: {} as Record<string, string>,
	dataset: {} as Record<string, string>,
	replaceChildren() {},
});

describe("a shader background without WebGL", () => {
	it("draws a CSS gradient of its colours, says so, and does not throw", () => {
		const shaders = load(() => null);
		const el = element();
		const mounted = shaders.mount(el, "meshGradient", {
			colors: ["#0b1220", "#16324a"],
		});
		expect(mounted.fallback).toBe(true);
		expect(el.style.background).toBe(
			"linear-gradient(135deg, #0b1220, #16324a)",
		);
		expect(el.dataset.shaderFallback).toBe("true");
		expect(() => mounted.dispose()).not.toThrow();
	});

	it("falls back too when WebGL looks present but the shader cannot start", () => {
		const shaders = load(() => ({}));
		const el = element();
		expect(shaders.mount(el, "staticMeshGradient").fallback).toBe(true);
		expect(el.dataset.shaderFallback).toBe("true");
	});

	it("still names an unknown shader", () => {
		expect(() => load(() => null).mount(element(), "nope")).toThrow(
			/Unknown shader/,
		);
	});
});

describe("the shaders a page can mount", () => {
	it("offers what the guide teaches, each with defaults", () => {
		const shaders = load(() => null);
		for (const name of Object.keys(SHADER_HELP))
			expect(shaders.names).toContain(name);
		for (const name of shaders.names)
			expect(Object.keys(shaders.defaults(name)).length, name).toBeGreaterThan(
				5,
			);
	});

	it("names the choices when a named setting is wrong", () => {
		expect(() =>
			load(() => ({})).mount(element(), "dithering", { shape: "cube" }),
		).toThrow(/shape "cube".*wave/);
	});
});

describe("a shader that needs the noise picture", () => {
	it("waits for the picture to load instead of falling back to a flat gradient", () => {
		const pictures: { complete: boolean; onload?: () => void }[] = [];
		const context: Record<string, unknown> = {
			document: {
				createElement: () => ({ getContext: () => ({}), style: {} }),
			},
			window: {},
			Image: class {
				complete = false;
				onload?: () => void;
				constructor() {
					pictures.push(this);
				}
			},
		};
		context.globalThis = context;
		runInNewContext(MOD_SHADERS_SOURCE, context);
		const el = element();
		(context.ytimesyShaders as Shaders).mount(el, "godRays");
		expect(pictures).toHaveLength(1);
		expect(el.dataset.shaderFallback).toBeUndefined();
		// Loaded, it starts (this stand-in has no real WebGL, so the start is what falls back).
		pictures[0]?.onload?.();
		expect(el.dataset.shaderFallback).toBe("true");
	});
});
