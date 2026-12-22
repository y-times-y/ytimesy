import { ArrowUp, Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { revealPath } from "./reveal";
import { CLASSIC, WORLDS, type World } from "./worlds";
import "./live-hero.css";

/** What the page can be: the classic look, then every world. */
const PICKS = [CLASSIC, ...WORLDS] as const;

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

/** Opens a world over the page, or takes it away again (`leave`) the way it came. */
function open(
	frame: HTMLIFrameElement,
	world: World,
	signal: AbortSignal,
	leave = false,
) {
	const { width, height } = frame.getBoundingClientRect();
	return new Promise<void>((done) => {
		const start = performance.now();
		const step = (now: number) => {
			const t = calm() || signal.aborted ? 1 : (now - start) / REVEAL_MS;
			if (t >= 1) {
				frame.style.clipPath = leave ? "inset(100% 0 0 0)" : "none";
				return done();
			}
			frame.style.clipPath = `path("${revealPath(world.reveal, leave ? 1 - t : t, width, height) || "M0 0Z"}")`;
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
	const [shown, setShown] = useState<string>(CLASSIC.id);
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
			for (let i = from; ; i = (i + 1) % PICKS.length) {
				const world = PICKS[i] as (typeof PICKS)[number];
				if (!once) await inView(box, signal);
				for (const left of box.querySelectorAll<HTMLElement>(
					"iframe:not([data-open])",
				))
					left.remove();
				const ready = world.id === "classic" ? null : prepare(world, box);
				if (!once) {
					for (let end = 1; end <= world.ask.length; end++) {
						setAsk(world.ask.slice(0, end));
						await wait(TYPE_MS, signal);
					}
					await wait(420, signal);
				} else setAsk(world.ask);
				const frame = await ready;
				if (signal.aborted) return;
				const before =
					box.querySelectorAll<HTMLIFrameElement>("iframe[data-open]");
				setShown(world.id);
				if (frame && world.id !== "classic") {
					frame.dataset.open = "true";
					tell(frame, "message.sent");
					await open(frame, world, signal);
				} else {
					// The page itself is the classic look: the worlds over it leave.
					const top = before[before.length - 1];
					const was = WORLDS.find((other) => other.id === top?.dataset.world);
					for (const under of before) if (under !== top) under.remove();
					if (top && was) await open(top, was, signal, true);
				}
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
		const timer = setTimeout(() => {
			// A look picked before the show began stays.
			if (!run.current) start(1, false);
		}, 3000);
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
					{PICKS.map((world, index) => (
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
							const at = PICKS.findIndex((world) => world.id === shown);
							start((at + 1) % PICKS.length, false);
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
