import { Check, Laptop } from "lucide-react";
import { MatrixDotLoader } from "#/components/ui/matrix-dot-loader";
import { ClaudeMark } from "#/features/sessions/claude-mark";
import { CodexMark } from "#/features/sessions/codex-mark";
import { GrokMark } from "#/features/sessions/grok-mark";
import { ModelProviderLogo } from "#/features/sessions/model-provider-logo";
import { YSquaredMark } from "#/features/workspace/y-squared-mark";
import "./reasons.css";
import { WorldScene } from "./world-scene";
import { WORLDS } from "./worlds";

const PLANS = [
	{ name: "ChatGPT", mark: <CodexMark size={44} /> },
	{ name: "Claude", mark: <ClaudeMark size={44} /> },
	{ name: "Grok", mark: <GrokMark size={40} /> },
	{
		name: "Your API key",
		mark: <ModelProviderLogo provider="openrouter" size={40} />,
	},
];

const NIGHT = [
	{ time: "1:12 AM", title: "Dark mode toggle", state: "Pull request ready" },
	{ time: "2:40 AM", title: "Billing page", state: "Pull request ready" },
	{ time: "3:05 AM", title: "Rate-limit the public API", state: null },
	{ time: "3:21 AM", title: "Onboarding emails", state: null },
];

const CREW = [
	{ title: "Dark mode", state: "Pull request ready" },
	{ title: "Billing page", state: "Fixing a failing test" },
	{ title: "New emails", state: "Needs you" },
];

/**
 * Why someone would switch, one reason to a screen: said in a few words, then
 * shown. Each claim is one the product keeps today (README, "Why ytimesy").
 */
export function Reasons() {
	return (
		<div className="reasons">
			<section className="reason reason-yours" aria-labelledby="reason-yours">
				<div className="reason-words">
					<h2 id="reason-yours">Don't like it? Tell it to change.</h2>
					<p>
						Ask for a look, a panel or a button. It changes while you watch.
					</p>
				</div>
				<div className="reason-slices" aria-hidden="true">
					{WORLDS.map((world) => (
						<img
							key={world.id}
							src={`/looks/${world.id}.webp`}
							alt=""
							width={960}
							height={540}
							loading="lazy"
							decoding="async"
						/>
					))}
				</div>
			</section>

			<section className="reason reason-plan" aria-labelledby="reason-plan">
				<WorldScene id="blue-mountains" />
				<div className="reason-words">
					<h2 id="reason-plan">You already pay for AI. Use that.</h2>
					<p>No second AI bill. ytimesy is free in beta.</p>
				</div>
				<ul className="reason-plans">
					{PLANS.map((plan) => (
						<li key={plan.name}>
							{plan.mark}
							<span>{plan.name}</span>
						</li>
					))}
				</ul>
			</section>

			<section className="reason reason-night" aria-labelledby="reason-night">
				<WorldScene id="pixel-village" />
				<div className="reason-words">
					<h2 id="reason-night">Close your laptop. It keeps going.</h2>
					<p>Each agent has its own cloud machine. Or run it on your Mac.</p>
				</div>
				<div className="reason-log" aria-hidden="true">
					<p className="reason-log-head">
						<Laptop size={16} strokeWidth={1.5} />
						Your laptop
						<span>Asleep</span>
					</p>
					{NIGHT.map((row) => (
						<p key={row.title}>
							<time>{row.time}</time>
							<strong>{row.title}</strong>
							<span>
								{row.state ? (
									<Check size={14} strokeWidth={2.4} />
								) : (
									<MatrixDotLoader />
								)}
								{row.state ?? "Working"}
							</span>
						</p>
					))}
				</div>
			</section>

			<section className="reason reason-calm" aria-labelledby="reason-calm">
				<WorldScene id="woodblock-sea" />
				<div className="reason-words">
					<h2 id="reason-calm">Stop babysitting your agents.</h2>
					<p>
						Tell the Super agent what you want. It runs the threads and brings
						you the decisions.
					</p>
				</div>
				<div className="reason-ask" aria-hidden="true">
					<p className="reason-ask-you">
						Ship dark mode, the billing page and the new emails.
					</p>
					<p className="reason-ask-from">
						<YSquaredMark size={20} />
						Super agent
					</p>
					<p>On it. Three threads, one needs you.</p>
					<ul>
						{CREW.map((thread) => (
							<li key={thread.title}>
								<strong>{thread.title}</strong>
								<span>{thread.state}</span>
							</li>
						))}
					</ul>
					<p className="reason-ask-question">
						Send emails in each person's language, or always in English?
					</p>
					<p className="reason-ask-options">
						<span>Their language</span>
						<span>Always English</span>
					</p>
				</div>
			</section>
		</div>
	);
}
