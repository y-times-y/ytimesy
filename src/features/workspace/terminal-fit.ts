/**
 * Keeps a terminal fitted to its panel, so the last line (the prompt) is
 * always inside it: fits now, a frame later, when fonts are loaded, when the
 * panel is resized, shown again (a tab switch) or the window changes.
 * Returns the stop function.
 */
export function keepFitted(
	container: HTMLElement,
	fit: () => void,
	resized: () => void,
) {
	let frame = 0;
	const refit = () => {
		cancelAnimationFrame(frame);
		frame = requestAnimationFrame(() => {
			if (container.clientWidth === 0 || container.clientHeight === 0) return;
			fit();
			resized();
		});
	};
	const resize = new ResizeObserver(refit);
	resize.observe(container);
	// A hidden tab has no size; shown again, it is fitted again.
	const visible = new IntersectionObserver(refit);
	visible.observe(container);
	window.addEventListener("resize", refit);
	document.addEventListener("visibilitychange", refit);
	void document.fonts?.ready.then(refit);
	refit();
	return () => {
		cancelAnimationFrame(frame);
		resize.disconnect();
		visible.disconnect();
		window.removeEventListener("resize", refit);
		document.removeEventListener("visibilitychange", refit);
	};
}

/** Hands an address from the terminal's output to the browser, and says so when that fails. */
export async function openTerminalLink(
	url: string,
	showFailure: (url: string) => void,
) {
	const desktop = window.ytimesyDesktop;
	if (desktop?.openLink) {
		if (!(await desktop.openLink(url).catch(() => false))) showFailure(url);
		return;
	}
	window.open(url, "_blank", "noopener,noreferrer");
}
