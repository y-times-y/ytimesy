// Runs inside the terminal's web view: it only draws. What is typed comes from
// the app's own keyboard, and the connection is the app's.
/* global Terminal, FitAddon */
(() => {
	const say = (message) =>
		window.ReactNativeWebView.postMessage(JSON.stringify(message));
	const box = document.getElementById("terminal");
	const term = new Terminal({
		convertEol: true,
		cursorBlink: true,
		cursorInactiveStyle: "block",
		fontFamily: "ui-monospace, Menlo, monospace",
		fontSize: 12,
		scrollback: 2000,
		theme: {
			background: "#0A0A0A",
			foreground: "#EDEDED",
			cursor: "#EDEDED",
		},
	});
	const fit = new FitAddon.FitAddon();
	term.loadAddon(fit);
	term.open(box);
	// The app has the keyboard; the page must never bring up its own.
	term.textarea.disabled = true;
	const size = () => ({ cols: term.cols, rows: term.rows });
	term.onData((data) => say({ type: "data", data }));
	term.onResize(() => say({ type: "size", ...size() }));
	new ResizeObserver(() => fit.fit()).observe(box);

	const arrow = (letter) =>
		`\x1b${term.modes.applicationCursorKeysMode ? "O" : "["}${letter}`;
	window.terminal = {
		write(base64) {
			term.write(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
		},
		reset: () => term.reset(),
		arrow: (letter) => term.input(arrow(letter)),
		paste: (text) => term.paste(text),
	};

	// A finger scrolls history, or moves through a full-screen program.
	let y = 0;
	let moved = false;
	box.addEventListener(
		"touchstart",
		(event) => {
			y = event.touches[0].clientY;
			moved = false;
		},
		{ passive: true },
	);
	box.addEventListener(
		"touchmove",
		(event) => {
			event.preventDefault();
			const row = box.clientHeight / term.rows;
			const rows = Math.trunc((y - event.touches[0].clientY) / row);
			if (!rows) return;
			moved = true;
			y -= rows * row;
			if (term.buffer.active.type === "normal") return term.scrollLines(rows);
			term.input(arrow(rows > 0 ? "B" : "A").repeat(Math.abs(rows)));
		},
		{ passive: false },
	);
	box.addEventListener("touchend", (event) => {
		event.preventDefault();
		if (!moved) say({ type: "tap" });
	});
	fit.fit();
	say({ type: "ready", ...size() });
})();
