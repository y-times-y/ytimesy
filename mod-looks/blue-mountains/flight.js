(() => {
	const DOT = 5; // CSS pixels per printed dot
	const PERIOD = 10240;
	const TAU = Math.PI * 2;
	const INK = [0x12 / 255, 0x38 / 255, 0xcf / 255];
	const PAPER = [0xf6 / 255, 0xf4 / 255, 0xec / 255];
	const still = matchMedia("(prefers-reduced-motion: reduce)");

	let canvas = document.getElementById("film"), gl = null, at = {};

	// Opens the projector. A canvas that was refused or lost a context stays dead, so each try gets a new one.
	function open() {
		const fresh = document.createElement("canvas");
		canvas.replaceWith(fresh);
		canvas = fresh;
		gl = canvas.getContext("webgl2", { alpha: false, antialias: false });
		if (!gl) return;
		build();
		size();
	}
	function build() {
		const program = gl.createProgram();
		for (const [type, source] of [[gl.VERTEX_SHADER, FLIGHT_VERTEX], [gl.FRAGMENT_SHADER, FLIGHT_FRAGMENT]]) {
			const shader = gl.createShader(type);
			gl.shaderSource(shader, source);
			gl.compileShader(shader);
			if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(shader));
			gl.attachShader(program, shader);
		}
		gl.linkProgram(program);
		gl.useProgram(program);
		gl.bindVertexArray(gl.createVertexArray());
		at = {};
		for (const name of ["uRes", "uTime", "uCam", "uLook", "uMoon", "uWork", "uSend", "uDone", "uEvent", "uGlider", "uInk", "uPaper"]) at[name] = gl.getUniformLocation(program, name);
	}
	const dots = (pixels) => Math.max(1, Math.ceil(pixels / DOT));

	function size() {
		if (!gl) return;
		canvas.width = dots(innerWidth);
		canvas.height = dots(innerHeight);
		canvas.style.width = canvas.width * DOT + "px";
		canvas.style.height = canvas.height * DOT + "px";
		gl.viewport(0, 0, canvas.width, canvas.height);
		draw(); // resizing clears the canvas
	}

	// ---- State of the flight ----
	const valley = (z) => 20 * Math.sin(z * TAU / PERIOD * 19) + 9 * Math.sin(z * TAU / PERIOD * 43 + 1.3);
	let time = 20, z = 400, surge = 0, work = 0;
	let agents = 0, turnRunning = false;
	let sentAt = -1, doneAt = -1;
	let moonClock = 0.36;
	const gliders = Array.from({ length: 5 }, () => ({ on: 0, leave: -1 }));

	// The surprises come in a shuffled round, so none repeats until all have played.
	const LENGTH = { 1: 3.2, 2: 4.6, 3: 6.5, 4: 5.5, 5: 2.6 };
	let round = [2, 4, 1, 3, 5], event = { kind: 0, start: 0, seed: 0 }, nextEvent = time + 2.5;

	function events() {
		if (event.kind && time - event.start > LENGTH[event.kind]) {
			event.kind = 0;
			nextEvent = time + 2.5 + Math.random() * 2;
		}
		if (!event.kind && time >= nextEvent) {
			if (!round.length) round = [1, 2, 3, 4, 5].sort(() => Math.random() - 0.5);
			event = { kind: round.shift(), start: time, seed: Math.random() };
		}
	}

	function step(dt) {
		time += dt;
		const working = Math.max(agents, turnRunning ? 1 : 0);
		work += ((working ? 1 : 0) - work) * Math.min(1, dt * 1.5);
		surge *= Math.exp(-dt * 1.1);
		z = (z + dt * (17 + 13 * work + 70 * surge)) % PERIOD;
		moonClock = (moonClock + dt / 150) % 1;
		gliders.forEach((g, i) => {
			if (g.leave >= 0) {
				if (time - g.leave > 2.4) { g.leave = -1; g.on = 0; }
			} else g.on += ((i < working ? 1 : 0) - g.on) * Math.min(1, dt * 2);
		});
		events();
	}

	function draw() {
		const w = canvas.width, h = canvas.height, aspect = w / h;
		// Camera: follows the water, leans into its bends, breathes up and down.
		const x = valley(z), ahead = valley(z + 34), slope = (ahead - x) / 34;
		const bend = (valley(z + 60) - 2 * valley(z + 30) + x) / 900;
		const yaw = Math.atan(slope) * 0.75;
		const y = 15 + 3.5 * Math.sin(time * 0.31) - 2.5 * surge;
		const pitch = -0.10 + 0.02 * Math.sin(time * 0.23);
		// The moon climbs, slows while it is grand, then leaves the top as the next one rises.
		const k = moonClock * 2 - 1;
		const radius = 0.33;
		const moonX = Math.min(0.30, aspect * 0.22) - slope * 0.10;
		const moonY = 0.16 + 0.75 * (0.75 * k * k * k + 0.25 * k) * 1.25;

		gl.uniform2f(at.uRes, w, h);
		gl.uniform1f(at.uTime, time);
		gl.uniform3f(at.uCam, x, y, z);
		gl.uniform3f(at.uLook, yaw, pitch, Math.max(-0.16, Math.min(0.16, bend * 22)));
		gl.uniform3f(at.uMoon, moonX, moonY, radius);
		gl.uniform1f(at.uWork, work);
		const sent = sentAt < 0 ? -1 : time - sentAt;
		gl.uniform1f(at.uSend, sent < 0 || sent > 2.6 ? -1 : 4 + 60 * sent + 40 * sent * sent);
		const done = doneAt < 0 ? -1 : (time - doneAt) / 3;
		gl.uniform1f(at.uDone, done < 0 || done > 1 ? -1 : done);
		gl.uniform3f(at.uEvent, event.kind, event.kind ? (time - event.start) / LENGTH[event.kind] : 0, event.seed);

		const data = new Float32Array(20);
		gliders.forEach((g, i) => {
			if (g.on < 0.03) return;
			const side = i % 2 ? 1 : -1, row = Math.ceil(i / 2);
			let gx = 0.02 + side * row * 0.24 + 0.05 * Math.sin(time * 0.7 + i * 2);
			let gy = -0.17 - row * 0.05 + 0.035 * Math.sin(time * 1.1 + i * 1.7) - (1 - g.on) * 0.6;
			let s = 0.075 * (1 - row * 0.12);
			let bank = -0.35 * Math.cos(time * 0.7 + i * 2) * side;
			if (g.leave >= 0) { // off to the moon
				const u = (time - g.leave) / 2.4, e = u * u * (3 - 2 * u);
				gx += (moonX - gx) * e + Math.sin(u * Math.PI) * -0.25;
				gy += (moonY - gy) * e;
				s *= 1 - 0.95 * e;
				bank += Math.sin(u * Math.PI) * 1.1;
			}
			data.set([gx, gy, s, bank], i * 4);
		});
		gl.uniform4fv(at.uGlider, data);
		gl.uniform3fv(at.uInk, INK);
		gl.uniform3fv(at.uPaper, PAPER);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
	}

	// ---- What the app tells us ----
	function sent() {
		sentAt = time;
		surge = 1;
	}
	function finished() {
		if (doneAt >= 0 && time - doneAt < 5) return; // the turn event and the thread list report the same finish
		doneAt = time;
		const flying = gliders.filter((g) => g.on > 0.5 && g.leave < 0).pop();
		if (flying) flying.leave = time;
	}
	const app = window.ytimesy;
	if (app) {
		app.on("message.sent", sent);
		app.on("turn.started", () => { turnRunning = true; });
		app.on("turn.finished", () => { turnRunning = false; finished(); });
		const poll = async () => {
			try {
				const count = (await app.threads.list()).filter((thread) => thread.status === "working").length;
				if (count < agents) finished();
				agents = count;
			} catch { /* the list is optional: turn events still drive the scene */ }
			setTimeout(poll, 3000);
		};
		poll();
	}

	// ---- The film: 30 frames a second, like a print run through a gate ----
	let last = 0;
	function frame(now) {
		requestAnimationFrame(frame);
		if (still.matches || now - last < 31) return;
		step(Math.min(0.1, (now - last) / 1000));
		last = now;
		if (gl && !gl.isContextLost()) draw();
	}
	addEventListener("resize", size);
	open();
	// The page can load before it has a size, and the GPU can take its context away: keep checking both.
	setInterval(() => {
		if (!gl || gl.isContextLost()) open();
		else if (canvas.width !== dots(innerWidth) || canvas.height !== dots(innerHeight)) size();
	}, 250);
	requestAnimationFrame(frame);
})();

