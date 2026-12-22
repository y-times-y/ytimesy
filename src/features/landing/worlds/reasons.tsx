import { Bookmark, GitFork, KeyRound, MonitorPlay, Wrench } from "lucide-react";
import type { CSSProperties } from "react";
import { ClaudeMark } from "#/features/sessions/claude-mark";
import { CodexMark } from "#/features/sessions/codex-mark";
import { GrokMark } from "#/features/sessions/grok-mark";
import { ThreadMark } from "#/features/workspace/thread-mark";
import { YSquaredMark } from "#/features/workspace/y-squared-mark";
import { BENCHMARK, HARNESS_POST_PATH } from "../landing-facts";
import "./reasons.css";
import { AskedFor } from "./asked-for";
import { CloudMove } from "./cloud-move";
import { WorldScene } from "./world-scene";

/** What the harness runs on: the plan or key the person already has. */
const FUEL = [
	{ name: "ChatGPT plan", mark: <CodexMark size={30} /> },
	{ name: "Claude plan", mark: <ClaudeMark size={30} /> },
	{ name: "Grok plan", mark: <GrokMark size={27} /> },
	{ name: "API keys", mark: <KeyRound size={27} strokeWidth={1.75} /> },
];

/** What the harness adds to a model (README, "Why ytimesy"). */
const ADDS = [
	{
		icon: GitFork,
		title: "Splits the work",
		line: "Agents build in parallel, each on its own copy.",
	},
	{
		icon: MonitorPlay,
		title: "Tries it in a browser",
		line: "Screenshots land in your pull request.",
	},
	{
		icon: Wrench,
		title: "Fixes failing checks",
		line: "It picks them up and keeps going.",
	},
	{
		icon: Bookmark,
		title: "Remembers you",
		line: "Say \u201cuse pnpm\u201d once.",
	},
];

const CREW = [
	{ title: "Dark mode", state: "Pull request ready", color: "#7fb2ff" },
	{ title: "Billing page", state: "Working", color: "#9ad14b" },
	{ title: "Emails", state: "Needs you", color: "#ff8a94" },
	{ title: "Rate limits", state: "Working", color: "#ff9d6c" },
	{ title: "Settings test", state: "Merged", color: "#e3b92f" },
];

/** Lines between one point and a row of `count` even columns, in a 1000 by 100 box. */
function Lines({
	count,
	colors,
	upward = false,
}: {
	count: number;
	colors?: readonly string[];
	upward?: boolean;
}) {
	return (
		<svg
			className="reason-lines"
			viewBox="0 0 1000 100"
			preserveAspectRatio="none"
			aria-hidden="true"
		>
			{Array.from({ length: count }, (_, index) => {
				const x = ((index + 0.5) * 1000) / count;
				const path = upward
					? `M${x} 0C${x} 60 500 40 500 100`
					: `M500 0C500 60 ${x} 40 ${x} 100`;
				const color = colors?.[index] ?? "#8a8a8a";
				return (
					<g key={x} stroke={color}>
						<path d={path} />
						<path
							d={path}
							className="reason-lines-flow"
							pathLength={100}
							style={{ animationDelay: `${index * -0.7}s` }}
						/>
					</g>
				);
			})}
		</svg>
	);
}

/**
 * Why someone would switch, one reason to a screen: said in a few words, then
 * shown. Each claim is one the product keeps today (README, "Why ytimesy").
 */
export function Reasons() {
	return (
		<div className="reasons">
			<section className="reason reason-yours" aria-labelledby="reason-yours">
				<div className="reason-words">
					<h2 id="reason-yours">Missing a feature? The app builds it.</h2>
					<p>
						Say what you need. The desktop app adds it to itself while you keep
						working.
					</p>
				</div>
				<AskedFor />
			</section>

			<section
				className="reason reason-harness"
				aria-labelledby="reason-harness"
			>
				<div className="reason-words">
					<h2 id="reason-harness">Our own harness. Your subscription.</h2>
					<p>
						ytimesy isn't a window onto someone else's agent. It is the agent,
						and it runs on the plan you already pay for.
					</p>
				</div>
				<div className="harness">
					<ul className="harness-fuel">
						{FUEL.map((fuel) => (
							<li key={fuel.name}>
								{fuel.mark}
								<span>{fuel.name}</span>
							</li>
						))}
					</ul>
					<Lines count={4} upward />
					<p className="harness-core">ytimesy harness</p>
					<Lines count={4} />
					<ul className="harness-adds">
						{ADDS.map(({ icon: Icon, title, line }) => (
							<li key={title}>
								<Icon size={22} strokeWidth={1.6} aria-hidden="true" />
								<strong>{title}</strong>
								<span>{line}</span>
							</li>
						))}
					</ul>
				</div>
				<p className="harness-note">
					Level with Codex on the same model: {BENCHMARK.ours.score}% to{" "}
					{BENCHMARK.codexMax.score}% on Terminal-Bench 4.0.{" "}
					<a href={HARNESS_POST_PATH}>See how it works</a>
				</p>
			</section>

			<section className="reason reason-night" aria-labelledby="reason-night">
				<WorldScene id="pixel-village" />
				<div className="reason-words">
					<h2 id="reason-night">Flip to Cloud. Close your laptop.</h2>
					<p>
						One toggle moves a thread from your Mac to its own cloud machine. It
						keeps working while your Mac is off.
					</p>
				</div>
				<CloudMove />
			</section>

			<section className="reason reason-calm" aria-labelledby="reason-calm">
				<WorldScene id="planets" />
				<div className="reason-words">
					<h2 id="reason-calm">One chat runs every agent.</h2>
					<p>
						The Super agent starts your threads, follows each one and comes to
						you only for a decision.
					</p>
				</div>
				<div className="crew">
					<div className="crew-top">
						<YSquaredMark size={40} />
					</div>
					<Lines count={5} colors={CREW.map((thread) => thread.color)} />
					<ul>
						{CREW.map((thread) => (
							<li
								key={thread.title}
								style={{ "--thread-color": thread.color } as CSSProperties}
								data-needs={thread.state === "Needs you" || undefined}
							>
								<span className="crew-mark">
									<ThreadMark size={24} />
								</span>
								<strong>{thread.title}</strong>
								<span>{thread.state}</span>
							</li>
						))}
					</ul>
					<div className="crew-ask">
						<p>
							<strong>Emails</strong> asks: each person's language, or always
							English?
						</p>
						<p className="crew-options" aria-hidden="true">
							<span>Their language</span>
							<span>Always English</span>
						</p>
					</div>
				</div>
			</section>
		</div>
	);
}
