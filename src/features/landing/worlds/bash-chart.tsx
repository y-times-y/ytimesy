import type { CSSProperties } from "react";
import { BASH_TEST } from "../landing-facts";

const LONGEST = Math.max(...BASH_TEST.map(({ tools }) => tools));
const count = (tokens: number) => tokens.toLocaleString("en-US");

function Bar({ kind, tokens }: { kind: "tools" | "bash"; tokens: number }) {
	return (
		<span className="bash-bar" data-kind={kind}>
			<i style={{ "--share": tokens / LONGEST } as CSSProperties} />
			<span className="sr-only">
				{kind === "bash" ? "Only bash" : "With read, write and edit"}
			</span>
			<span>{count(tokens)}</span>
		</span>
	);
}

/** What each model read per run with the file tools (gray) and with only bash (white, as its tool above). */
export function BashChart() {
	return (
		<figure className="bash-chart">
			<figcaption>
				<strong>Input tokens per run</strong>
				<span className="bash-key" aria-hidden="true">
					<span data-kind="tools">With read, write, edit</span>
					<span data-kind="bash">Only bash</span>
				</span>
			</figcaption>
			<ul>
				{BASH_TEST.map(({ model, tools, bash }) => (
					<li key={model}>
						<strong>{model}</strong>
						<span className="bash-bars">
							<Bar kind="tools" tokens={tools} />
							<Bar kind="bash" tokens={bash} />
						</span>
						<b>−{Math.round((1 - bash / tools) * 100)}%</b>
					</li>
				))}
			</ul>
			<p>All 240 runs passed, with the file tools and without.</p>
		</figure>
	);
}
