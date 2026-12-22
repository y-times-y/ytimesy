import { Check, X } from "lucide-react";
import type { ReactNode } from "react";
import { MatrixDotLoader } from "#/components/ui/matrix-dot-loader";

const BOARD = [
	{ name: "Working", threads: ["Billing page", "Rate limits"] },
	{ name: "Needs me", threads: ["Emails"] },
	{ name: "Done", threads: ["Dark mode", "Settings test"] },
];

/**
 * Features people can ask the app for, each shown as what it adds. Every one
 * is a kind of change the app makes today: a page in place of the thread list
 * (mods-parts), a panel on live data with a button that acts
 * (mods-plugin-data), a slash command (mods-small-slots) and a tool for the
 * agents (mods-plugins).
 */
const ASKED: readonly { ask: string; made: ReactNode }[] = [
	{
		ask: "Show my pull requests, and let me rerun the failed checks.",
		made: (
			<ul className="asked-list">
				<li>
					<Check size={16} strokeWidth={2.2} data-ok="true" />
					<strong>Dark mode</strong>
					<span>14 passed</span>
				</li>
				<li>
					<X size={16} strokeWidth={2.2} data-ok="false" />
					<strong>Billing page</strong>
					<span>1 failed</span>
					<b>Rerun</b>
				</li>
				<li>
					<MatrixDotLoader />
					<strong>Rate limits</strong>
					<span>Running</span>
				</li>
			</ul>
		),
	},
	{
		ask: "Give my agents a tool that searches our error logs.",
		made: (
			<div className="asked-chat">
				<p>Why did checkout fail last night?</p>
				<code>search_logs "checkout" since yesterday</code>
				<span>
					Found it: 212 timeouts from the tax service after 1:40 AM. I'm adding
					a retry.
				</span>
			</div>
		),
	},
	{
		ask: "Turn my thread list into a board.",
		made: (
			<div className="asked-board">
				{BOARD.map((column) => (
					<div key={column.name}>
						<span>{column.name}</span>
						{column.threads.map((thread) => (
							<strong key={thread}>{thread}</strong>
						))}
					</div>
				))}
			</div>
		),
	},
	{
		ask: "Add a /standup command that sums up what I shipped.",
		made: (
			<div className="asked-chat">
				<code>/standup</code>
				<span>
					Shipped: dark mode and the settings test fix. In progress: billing
					page. Waiting on you: emails.
				</span>
			</div>
		),
	},
];

export function AskedFor() {
	return (
		<ul className="asked">
			{ASKED.map(({ ask, made }) => (
				<li key={ask}>
					<p className="asked-ask">{ask}</p>
					<div className="asked-made" aria-hidden="true">
						{made}
					</div>
				</li>
			))}
		</ul>
	);
}
