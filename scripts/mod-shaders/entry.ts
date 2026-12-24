/**
 * The entry of the shader bundle a mod's page can load with
 * `<script src="ytimesy/shaders.js"></script>` (src/domain/mod-builtins.ts):
 * Paper Shaders (Apache-2.0, see licenses/paper-shaders) plus a small `mount`,
 * so a page needs no WebGL code of its own. Built by build-mod-shaders.ts
 * into src/domain/mod-shaders-bundle.ts.
 */
import {
	DitheringShapes,
	DitheringTypes,
	defaultObjectSizing,
	defaultPatternSizing,
	ditheringFragmentShader,
	getShaderColorFromString,
	getShaderNoiseTexture,
	godRaysFragmentShader,
	meshGradientFragmentShader,
	neuroNoiseFragmentShader,
	ShaderFitOptions,
	ShaderMount,
	simplexNoiseFragmentShader,
	smokeRingFragmentShader,
	staticMeshGradientFragmentShader,
	staticRadialGradientFragmentShader,
} from "@paper-design/shaders";
import { dither, keepWebGLPictures } from "./dither";

type Params = Record<string, unknown>;

const SIZING = new Set([
	"fit",
	"scale",
	"rotation",
	"offsetX",
	"offsetY",
	"originX",
	"originY",
	"worldWidth",
	"worldHeight",
]);

/**
 * Each shader: its source, the defaults a plain mount uses, whether it needs
 * the noise texture, the settings that are one of a set of names, and the
 * uniform of a setting whose name differs.
 */
const SHADERS: Record<
	string,
	{
		fragment: string;
		defaults: Params;
		noise?: boolean;
		choices?: Record<string, Readonly<Record<string, number>>>;
		uniforms?: Record<string, string>;
	}
> = {
	meshGradient: {
		fragment: meshGradientFragmentShader,
		defaults: {
			...defaultObjectSizing,
			speed: 1,
			colors: ["#e0eaff", "#241d9a", "#f75092", "#9f50d3"],
			distortion: 0.8,
			swirl: 0.1,
			grainMixer: 0,
			grainOverlay: 0,
		},
	},
	staticMeshGradient: {
		fragment: staticMeshGradientFragmentShader,
		defaults: {
			...defaultObjectSizing,
			rotation: 270,
			speed: 0,
			colors: ["#ffad0a", "#6200ff", "#e2a3ff", "#ff99fd"],
			positions: 2,
			waveX: 1,
			waveXShift: 0.6,
			waveY: 1,
			waveYShift: 0.21,
			mixing: 0.93,
			grainMixer: 0,
			grainOverlay: 0,
		},
	},
	staticRadialGradient: {
		fragment: staticRadialGradientFragmentShader,
		defaults: {
			...defaultObjectSizing,
			scale: 1,
			speed: 0,
			colorBack: "#000000",
			colors: ["#00bbff", "#00ffe1", "#ffffff"],
			radius: 0.8,
			focalDistance: 0.99,
			focalAngle: 0,
			falloff: 0.24,
			mixing: 0.5,
			distortion: 0,
			distortionShift: 0,
			distortionFreq: 12,
			grainMixer: 0,
			grainOverlay: 0,
		},
	},
	simplexNoise: {
		fragment: simplexNoiseFragmentShader,
		defaults: {
			...defaultPatternSizing,
			scale: 0.6,
			speed: 0.5,
			colors: ["#4449CF", "#FFD1E0", "#F94446", "#FFD36B", "#FFFFFF"],
			stepsPerColor: 2,
			softness: 0,
		},
	},
	neuroNoise: {
		fragment: neuroNoiseFragmentShader,
		defaults: {
			...defaultPatternSizing,
			speed: 1,
			colorFront: "#ffffff",
			colorMid: "#47a6ff",
			colorBack: "#000000",
			brightness: 0.05,
			contrast: 0.3,
		},
	},
	smokeRing: {
		fragment: smokeRingFragmentShader,
		noise: true,
		defaults: {
			...defaultObjectSizing,
			speed: 0.5,
			colorBack: "#000000",
			colors: ["#ffffff"],
			noiseScale: 3,
			noiseIterations: 8,
			radius: 0.25,
			thickness: 0.65,
			innerShape: 0.7,
			scale: 0.8,
		},
	},
	godRays: {
		fragment: godRaysFragmentShader,
		noise: true,
		defaults: {
			...defaultObjectSizing,
			offsetX: 0,
			offsetY: -0.55,
			colorBack: "#000000",
			colorBloom: "#0000ff",
			colors: ["#a600ff6e", "#6200fff0", "#ffffff", "#33fff5"],
			density: 0.3,
			spotty: 0.3,
			midIntensity: 0.4,
			midSize: 0.2,
			intensity: 0.8,
			bloom: 0.4,
			speed: 0.75,
		},
	},
	dithering: {
		fragment: ditheringFragmentShader,
		defaults: {
			...defaultPatternSizing,
			speed: 1,
			scale: 0.6,
			colorBack: "#000000",
			colorFront: "#00b2ff",
			shape: "warp",
			type: "4x4",
			size: 2,
		},
		choices: { shape: DitheringShapes, type: DitheringTypes },
		uniforms: { size: "u_pxSize" },
	},
};

function hasWebGL2() {
	try {
		return Boolean(document.createElement("canvas").getContext("webgl2"));
	} catch {
		return false;
	}
}

/**
 * No WebGL (a machine without a GPU, a locked-down browser): the element gets
 * a plain CSS gradient of the shader's colours and says so with
 * data-shader-fallback="true", so the scene is never blank and nothing throws.
 */
function fallback(element: HTMLElement, all: Params) {
	const colors = (Array.isArray(all.colors) ? all.colors : [])
		.concat(all.colorBack ? [all.colorBack] : [])
		.map(String)
		.slice(0, 10);
	if (colors.length === 0) colors.push("#0b1220");
	element.style.background =
		colors.length === 1
			? colors[0]
			: `linear-gradient(135deg, ${colors.join(", ")})`;
	element.dataset.shaderFallback = "true";
	return { dispose: () => undefined, fallback: true };
}

/**
 * Draws a shader filling `element` (give it a size, for example position:fixed
 * with inset:0). `params` overrides the defaults (colors, speed, distortion...);
 * returns `{ dispose }`. Throws a readable error for an unknown shader name.
 * Without WebGL it draws a CSS gradient of the colours instead (see fallback).
 */
function mount(element: HTMLElement, name: string, params: Params = {}) {
	const shader = SHADERS[name];
	if (!shader)
		throw new Error(
			`Unknown shader "${name}". Use one of: ${Object.keys(SHADERS).join(", ")}.`,
		);
	const all: Params = { ...shader.defaults, ...params };
	for (const [key, names] of Object.entries(shader.choices ?? {}))
		if (!Object.hasOwn(names, String(all[key])))
			throw new Error(
				`Unknown ${key} "${all[key]}" for ${name}. Use one of: ${Object.keys(names).join(", ")}.`,
			);
	if (!hasWebGL2()) return fallback(element, all);
	const uniforms: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(all)) {
		if (key === "speed" || key === "frame") continue;
		if (key === "fit")
			uniforms.u_fit = ShaderFitOptions[value as keyof typeof ShaderFitOptions];
		else if (shader.choices?.[key])
			uniforms[`u_${key}`] = shader.choices[key][String(value)];
		else if (Array.isArray(value)) {
			uniforms[`u_${key}`] = value.map((color) =>
				getShaderColorFromString(String(color)),
			);
			uniforms[`u_${key}Count`] = value.length;
		} else if (typeof value === "string")
			uniforms[`u_${key}`] = getShaderColorFromString(value);
		else if (typeof value === "number" || typeof value === "boolean")
			uniforms[shader.uniforms?.[key] ?? `u_${key}`] = Number(value);
		else if (!SIZING.has(key)) continue;
	}
	let dispose: () => void = () => undefined;
	let disposed = false;
	const start = () => {
		if (disposed) return false;
		try {
			const mounted = new ShaderMount(
				element,
				shader.fragment,
				uniforms as never,
				undefined,
				Number(all.speed ?? 0),
				Number(all.frame ?? 0),
			);
			dispose = () => mounted.dispose();
			return false;
		} catch {
			element.replaceChildren();
			fallback(element, all);
			return true;
		}
	};
	const stop = () => {
		disposed = true;
		dispose();
	};
	const noise = shader.noise ? getShaderNoiseTexture() : undefined;
	if (noise) {
		uniforms.u_noiseTexture = noise;
		// The noise is a picture, and a shader started before it has loaded throws.
		if (!noise.complete) {
			noise.onload = () => start();
			noise.onerror = () => fallback(element, all);
			return { dispose: stop, fallback: false };
		}
	}
	return { fallback: start(), dispose: stop };
}

keepWebGLPictures();

(globalThis as Record<string, unknown>).ytimesyShaders = Object.freeze({
	dither,
	mount,
	names: Object.keys(SHADERS),
	defaults: (name: string) => ({ ...(SHADERS[name]?.defaults ?? {}) }),
});
