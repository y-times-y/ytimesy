/**
 * A CSS colour as plain `rgba(r, g, b, a)`, however it was written (hex,
 * named, oklch, color-mix(), var() of a token): the browser draws it once on
 * a 1x1 canvas and the pixel is read back. Null when it is not a colour or
 * there is no canvas (tests, the server).
 */
let canvas: CanvasRenderingContext2D | null | undefined;

function context() {
	if (canvas !== undefined) return canvas;
	try {
		const element = document.createElement("canvas");
		element.width = 1;
		element.height = 1;
		canvas = element.getContext("2d", { willReadFrequently: true });
	} catch {
		canvas = null;
	}
	return canvas;
}

/** A token's value as the page resolves it (var() and color-mix() included), via a probe element. */
export function resolvedTokenColor(
	token: string,
	scope: Element = document.documentElement,
): string | null {
	const value = getComputedStyle(scope).getPropertyValue(token).trim();
	if (!value) return null;
	const probe = document.createElement("span");
	probe.style.display = "none";
	probe.style.color = `var(${token})`;
	scope.append(probe);
	const color = getComputedStyle(probe).color;
	probe.remove();
	return resolveColor(color);
}

export function resolveColor(value: string): string | null {
	const draw = context();
	if (!draw || !value.trim()) return null;
	draw.clearRect(0, 0, 1, 1);
	draw.fillStyle = "#010203";
	const sentinel = draw.fillStyle;
	draw.fillStyle = value;
	if (draw.fillStyle === sentinel && value.trim().toLowerCase() !== "#010203")
		return null;
	draw.fillRect(0, 0, 1, 1);
	const [r = 0, g = 0, b = 0, a = 0] = draw.getImageData(0, 0, 1, 1).data;
	return `rgba(${r}, ${g}, ${b}, ${Math.round((a / 255) * 1000) / 1000})`;
}
