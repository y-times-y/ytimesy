import { ArrowUp, Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { revealPath } from "./reveal";
import { WORLDS, type World } from "./worlds";
import "./live-hero.css";

const REVEAL_MS = 1150;
const HOLD_MS = 6500;
const TYPE_MS = 34;

const wait = (ms: number, signal: AbortSignal) =>
	new Promise<void>((done, stop) => {
		if (signal.aborted) return stop(signal.reason);
		const timer = setTimeout(done, ms);
		signal.addEventListener("abort", () => {
			clearTimeout(timer);
			stop(signal.reason);
		});
	});

/** Resolves once the hero is on screen, so no world is loaded while a visitor reads further down. */
const inView = (element: HTMLElement, signal: AbortSignal) =>
	new Promise<void>((done, stop) => {
		const watch = new IntersectionObserver((entries) => {
			if (!entries.some((entry) => entry.isIntersecting)) return;
			watch.disconnect();
			done();
		});
		watch.observe(element);
		signal.addEventListener("abort", () => {
			watch.disconnect();
			stop(signal.reason);
		});
	});

const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A world's frame, loaded and hidden, ready to be opened. */
async function prepare(world: World, stage: HTMLElement) {
	const { worldDocument } = await import("./world-document");
	const frame = document.createElement("iframe");
	frame.title = "";
	frame.tabIndex = -1;
	frame.dataset.world = world.id;
	frame.style.clipPath = "inset(100% 0 0 0)";
	const loaded = new Promise<void>((done) => {
		frame.addEventListener("load", () => done(), { once: true });
	});
	frame.srcdoc = await worldDocument(world);
	stage.appendChild(frame);
	await loaded;
	await frame.contentDocument?.fonts.ready;
	return frame;
}

/** Tells the scene what an app tells it: it answers with its own moment. */
const tell = (frame: HTMLIFrameElement, event: string) =>
	frame.contentDocument
		?.querySelector("iframe")
		?.contentWindow?.postMessage({ world: event }, "*");

function open(frame: HTMLIFrameElement, world: World, signal: AbortSignal) {
	const { width, height } = frame.getBoundingClientRect();
	return new Promise<void>((done) => {
		const start = performance.now();
		const step = (now: number) => {
			const t = calm() || signal.aborted ? 1 : (now - start) / REVEAL_MS;
			if (t >= 1) {
				frame.style.clipPath = "none";
				return done();
			}
			frame.style.clipPath = `path("${revealPath(world.reveal, t, width, height) || "M0 0Z"}")`;
			requestAnimationFrame(step);
		};
		requestAnimationFrame(step);
	});
}

/**
 * The front page's demo of an app that changes when it is asked: a request
 * is typed, sent, and the page turns into that world (its live scene, its
 * headline and the app in it). It plays by itself until a visitor picks a
 * world; someone who asked their system for less motion only sees changes
 * they ask for.
 */
export function LiveHero() {
	const stage = useRef<HTMLDivElement>(null);
	const run = useRef<AbortController | null>(null);
	const [ask, setAsk] = useState("");
	const [shown, setShown] = useState<string | null>(null);
	const [playing, setPlaying] = useState(false);

	const start = (from: number, once: boolean) => {
		run.current?.abort();
		const control = new AbortController();
		run.current = control;
		const { signal } = control;
		setPlaying(!once);
		void (async () => {
			const box = stage.current;
			if (!box) return;
			for (let i = from; ; i = (i + 1) % WORLDS.length) {
				const world = WORLDS[i] as World;
				if (!once) await inView(box, signal);
				for (const left of box.querySelectorAll<HTMLElement>(
					"iframe:not([data-open])",
				))
					left.remove();
				const ready = prepare(world, box);
				if (!once) {
					for (let end = 1; end <= world.ask.length; end++) {
						setAsk(world.ask.slice(0, end));
						await wait(TYPE_MS, signal);
					}
					await wait(420, signal);
				} else setAsk(world.ask);
				const frame = await ready;
				if (signal.aborted) return;
				const before = box.querySelectorAll("iframe[data-open]");
				frame.dataset.open = "true";
				setShown(world.id);
				tell(frame, "message.sent");
				await open(frame, world, signal);
				for (const old of before) old.remove();
				if (once) return;
				await wait(HOLD_MS, signal);
				setAsk("");
				await wait(350, signal);
			}
		})().catch((reason) => {
			if (!signal.aborted) console.error(reason);
		});
	};

	// biome-ignore lint/correctness/useExhaustiveDependencies: starts once, after the page has settled.
	useEffect(() => {
		if (calm()) return;
		const timer = setTimeout(() => start(0, false), 1400);
		return () => {
			clearTimeout(timer);
			run.current?.abort();
		};
	}, []);

	return (
		<>
			<div ref={stage} className="worlds" aria-hidden="true" />
			<div className="world-dock">
				<div className="world-ask">
					<span data-empty={ask ? undefined : "true"}>
						{ask || "Ask the app to change itself"}
					</span>
					<ArrowUp size={16} strokeWidth={2} aria-hidden="true" />
				</div>
				<div className="world-picks">
					{WORLDS.map((world, index) => (
						<button
							key={world.id}
							type="button"
							aria-label={world.name}
							title={world.name}
							aria-pressed={shown === world.id}
							onClick={() => start(index, true)}
						>
							<img
								src={`/looks/${world.id}.webp`}
								alt=""
								width={56}
								height={35}
								loading="lazy"
								decoding="async"
							/>
						</button>
					))}
					<button
						type="button"
						className="world-play"
						aria-label={playing ? "Pause" : "Play"}
						title={playing ? "Pause" : "Play"}
						onClick={() => {
							if (playing) {
								run.current?.abort();
								setPlaying(false);
								return;
							}
							const at = WORLDS.findIndex((world) => world.id === shown);
							start((at + 1) % WORLDS.length, false);
						}}
					>
						{playing ? (
							<Pause size={14} strokeWidth={2} aria-hidden="true" />
						) : (
							<Play size={14} strokeWidth={2} aria-hidden="true" />
						)}
					</button>
				</div>
			</div>
		</>
	);
}
