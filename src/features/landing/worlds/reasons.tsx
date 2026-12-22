import { Check, Laptop, MessageCircleQuestion } from "lucide-react";
import { MatrixDotLoader } from "#/components/ui/matrix-dot-loader";
import { ClaudeMark } from "#/features/sessions/claude-mark";
import { CodexMark } from "#/features/sessions/codex-mark";
import { GrokMark } from "#/features/sessions/grok-mark";
import { ModelProviderLogo } from "#/features/sessions/model-provider-logo";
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
					<h2 id="reason-calm">Ten agents. One conversation.</h2>
					<p>A Super agent watches them all and comes to you with decisions.</p>
				</div>
				<div className="reason-ask" aria-hidden="true">
					<p className="reason-ask-from">
						<MessageCircleQuestion size={16} strokeWidth={1.5} />
						Super agent
					</p>
					<p>Nine threads are fine. Onboarding emails needs one answer:</p>
					<p className="reason-ask-question">
						Send them in the account's language, or always in English?
					</p>
					<p className="reason-ask-options">
						<span>Account's language</span>
						<span>Always English</span>
					</p>
				</div>
			</section>
		</div>
	);
}
