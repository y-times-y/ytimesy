import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { MOD_SHADERS_SOURCE } from "./mod-shaders-bundle";

type Mounted = { dispose(): void; fallback: boolean };
type Shaders = {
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

	it("falls back when the GPU is a software renderer, which would draw it on the CPU and starve the page", () => {
		for (const renderer of [
			"ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)",
			"llvmpipe (LLVM 15.0.7, 256 bits)",
		]) {
			const gl = {
				getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 37446 }),
				getParameter: (name: number) => (name === 37446 ? renderer : ""),
			};
			const el = element();
			expect(load(() => gl).mount(el, "meshGradient").fallback).toBe(true);
			expect(el.dataset.shaderFallback).toBe("true");
		}
	});

	it("still names an unknown shader", () => {
		expect(() => load(() => null).mount(element(), "nope")).toThrow(
			/Unknown shader/,
		);
	});
});
