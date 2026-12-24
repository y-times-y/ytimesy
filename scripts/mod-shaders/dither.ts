import { getShaderColorFromString } from "@paper-design/shaders";

/** `size` is one dot in CSS pixels; the number is what the shader reads. */
const TYPES = { "2x2": 2, "4x4": 4, "8x8": 8, halftone: 0 } as const;

export type DitherOptions = {
	colors?: readonly string[];
	size?: number;
	type?: keyof typeof TYPES;
};

const VERTEX = `#version 300 es
in vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_scene;
uniform vec2 u_size, u_cover;
uniform float u_px;
uniform int u_type, u_count;
uniform vec3 u_colors[4];
out vec4 o;
float bayer2(vec2 p) { p = floor(p); return fract(p.x / 2.0 + p.y * p.y * 0.75); }
float bayer4(vec2 p) { return bayer2(p * 0.5) * 0.25 + bayer2(p); }
float bayer8(vec2 p) { return bayer4(p * 0.5) * 0.25 + bayer2(p); }
void main() {
	vec2 at = vec2(gl_FragCoord.x, u_size.y - gl_FragCoord.y);
	vec2 cell = floor(at / u_px);
	vec2 mid = (cell + 0.5) * u_px;
	float limit;
	if (u_type == 0) {
		// Round dots on a grid turned 45 degrees, as in print.
		vec2 r = mat2(0.7071, 0.7071, -0.7071, 0.7071) * at / (u_px * 4.0);
		mid = mat2(0.7071, -0.7071, 0.7071, 0.7071) * (floor(r) + 0.5) * u_px * 4.0;
		vec2 c = cos((fract(r) - 0.5) * 6.28318);
		limit = clamp(0.5 - (c.x + c.y) * 0.25, 0.002, 0.998);
	} else if (u_type == 2) limit = bayer2(cell) + 0.125;
	else if (u_type == 4) limit = bayer4(cell) + 0.03125;
	else limit = bayer8(cell) + 0.0078125;
	vec4 s = texture(u_scene, (mid / u_size - 0.5) * u_cover + 0.5);
	float light = clamp(dot(s.rgb, vec3(0.299, 0.587, 0.114)), 0.0, 1.0);
	float step = light * float(u_count - 1);
	int i = int(floor(step)) + (fract(step) > limit ? 1 : 0);
	o = vec4(u_colors[min(i, u_count - 1)], 1.0);
}`;

/**
 * WebGL empties a canvas once its frame has been shown, and a reader that runs
 * before the page's own draw would find nothing: canvases in a page that loads
 * this script keep their picture.
 */
export function keepWebGLPictures() {
	if (typeof HTMLCanvasElement === "undefined") return;
	const get = HTMLCanvasElement.prototype.getContext;
	HTMLCanvasElement.prototype.getContext = function (
		this: HTMLCanvasElement,
		kind: string,
		options?: object,
	) {
		return get.call(
			this,
			kind,
			/webgl/.test(kind)
				? { ...options, preserveDrawingBuffer: true }
				: options,
		);
	} as typeof get;
}

function program(gl: WebGL2RenderingContext) {
	const made = gl.createProgram();
	for (const [kind, source] of [
		[gl.VERTEX_SHADER, VERTEX],
		[gl.FRAGMENT_SHADER, FRAGMENT],
	] as const) {
		const shader = gl.createShader(kind);
		if (!shader) throw new Error("No shader.");
		gl.shaderSource(shader, source);
		gl.compileShader(shader);
		gl.attachShader(made, shader);
	}
	gl.linkProgram(made);
	if (!gl.getProgramParameter(made, gl.LINK_STATUS))
		throw new Error(gl.getProgramInfoLog(made) ?? "The shader did not link.");
	return made;
}

/**
 * Draws `source` (any 2D or WebGL canvas, read again on every frame) into
 * `element` as ordered dither: its dark parts in the first colour, its light
 * parts in the last, dots between. The source covers the element like
 * `object-fit: cover`, and may be smaller. Returns `{ dispose, fallback }`;
 * without WebGL the element shows the source itself.
 */
export function dither(
	source: HTMLCanvasElement,
	element: HTMLElement,
	{
		colors = ["#0b1020", "#f3ead7"],
		size = 2,
		type = "8x8",
	}: DitherOptions = {},
) {
	if (!source || typeof source.getContext !== "function")
		throw new Error(
			"dither(sourceCanvas, targetElement, { colors, size, type }): the first argument is the canvas your scene is drawn on.",
		);
	if (!Array.isArray(colors) || colors.length < 2 || colors.length > 4)
		throw new Error("dither takes 2 to 4 colors, from dark to light.");
	if (!Object.hasOwn(TYPES, type))
		throw new Error(
			`Unknown type "${type}" for dither. Use one of: ${Object.keys(TYPES).join(", ")}.`,
		);
	const canvas = document.createElement("canvas");
	canvas.style.cssText = "display:block;width:100%;height:100%";
	const gl = canvas.getContext("webgl2", { alpha: false, antialias: false });
	let frame = 0;
	const plain = () => {
		source.style.cssText =
			"display:block;width:100%;height:100%;object-fit:cover";
		element.append(source);
		element.dataset.shaderFallback = "true";
		return { dispose: () => source.remove(), fallback: true };
	};
	if (!gl) return plain();
	let uSize: WebGLUniformLocation | null = null;
	let uCover: WebGLUniformLocation | null = null;
	let uPx: WebGLUniformLocation | null = null;
	const prepare = () => {
		const made = program(gl);
		// biome-ignore lint/correctness/useHookAtTopLevel: WebGL call, not a React hook.
		gl.useProgram(made);
		const at = (name: string) => gl.getUniformLocation(made, name);
		gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
		gl.bufferData(
			gl.ARRAY_BUFFER,
			new Float32Array([-1, -1, 3, -1, -1, 3]),
			gl.STATIC_DRAW,
		);
		const corner = gl.getAttribLocation(made, "a");
		gl.enableVertexAttribArray(corner);
		gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
		gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
		for (const [key, value] of [
			[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
			[gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
			[gl.TEXTURE_MIN_FILTER, gl.LINEAR],
			[gl.TEXTURE_MAG_FILTER, gl.LINEAR],
		] as const)
			gl.texParameteri(gl.TEXTURE_2D, key, value);
		gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
		gl.uniform1i(at("u_type"), TYPES[type]);
		gl.uniform1i(at("u_count"), colors.length);
		gl.uniform3fv(
			at("u_colors"),
			colors.flatMap((color) => getShaderColorFromString(color).slice(0, 3)),
		);
		uSize = at("u_size");
		uCover = at("u_cover");
		uPx = at("u_px");
	};
	try {
		prepare();
	} catch {
		return plain();
	}
	// The graphics process restarted (sleep, a driver reset): start over in place.
	const lost = (event: Event) => event.preventDefault();
	const restored = () => {
		prepare();
		canvas.width = 0;
	};
	canvas.addEventListener("webglcontextlost", lost);
	canvas.addEventListener("webglcontextrestored", restored);
	element.append(canvas);
	let last = Number.NEGATIVE_INFINITY;
	const draw = (now: number) => {
		frame = requestAnimationFrame(draw);
		// Print at up to 30 frames a second: dots hide the difference, the GPU does half the work.
		if (now - last < 30 || gl.isContextLost()) return;
		last = now;
		const ratio = devicePixelRatio || 1;
		const width = Math.round(canvas.clientWidth * ratio);
		const height = Math.round(canvas.clientHeight * ratio);
		if (!width || !height || !source.width || !source.height) return;
		if (canvas.width !== width || canvas.height !== height) {
			canvas.width = width;
			canvas.height = height;
			gl.viewport(0, 0, width, height);
		}
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
		const wide = width / height / (source.width / source.height);
		gl.uniform2f(uSize, width, height);
		gl.uniform2f(uCover, Math.min(1, wide), Math.min(1, 1 / wide));
		gl.uniform1f(uPx, Math.max(1, Math.round(size * ratio)));
		gl.drawArrays(gl.TRIANGLES, 0, 3);
	};
	frame = requestAnimationFrame(draw);
	return {
		dispose: () => {
			cancelAnimationFrame(frame);
			canvas.removeEventListener("webglcontextlost", lost);
			canvas.removeEventListener("webglcontextrestored", restored);
			canvas.remove();
			gl.getExtension("WEBGL_lose_context")?.loseContext();
		},
		fallback: false,
	};
}
