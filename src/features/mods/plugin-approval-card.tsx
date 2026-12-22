import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";
import type {
	PluginApprovalAnswer,
	PluginApprovalRequest,
} from "#/domain/plugin-approval";
import { useCustomizations } from "./customizations-store";

/**
 * An agent wrote a plugin (code with full access to this computer): it does
 * not run until the person clicks Approve here. Only a real click counts
 * (`isTrusted`): a script on the page cannot press the button, and a mod's
 * frame cannot reach the page at all. The card comes from the app's main
 * process with an id only it knows.
 */
function Card(props: { readonly request: PluginApprovalRequest }) {
	const { request } = props;
	const [working, setWorking] = useState(false);
	const answer = (event: React.MouseEvent, value: PluginApprovalAnswer) => {
		if (!event.isTrusted || working) return;
		setWorking(true);
		void desktopBridge()
			?.mods?.answerPluginApproval?.(request.id, value)
			.catch(() => setWorking(false));
	};
	const facts: [string, readonly string[]][] = [
		["Tools for the agent", request.tools],
		["Turn hooks", request.hooks],
		["Publishes", request.dataKeys],
		["Panel handlers", request.handlers],
	];
	return (
		<section
			className="plan-proposal"
			data-outcome="pending"
			data-plugin-approval={request.folder}
			aria-label="Plugin approval"
		>
			<header className="plan-proposal-header">
				<ShieldCheck size={14} aria-hidden="true" />
				<strong>Run {request.name} on this computer?</strong>
				<span
					className="plan-proposal-status"
					title="A plugin is code with full access to this computer: your files, the network and your accounts here. Approve only what you trust."
				>
					Full access
				</span>
			</header>
			<div className="plan-proposal-body">
				<p title={request.description}>
					{request.description || "An agent wrote this plugin."}
				</p>
				<details>
					<summary>What it can do</summary>
					<ul>
						{facts
							.filter(([, items]) => items.length)
							.map(([label, items]) => (
								<li key={label}>
									{label}: {items.join(", ")}
								</li>
							))}
						<li title={request.file}>Code: {request.folder}/</li>
					</ul>
				</details>
			</div>
			<div className="plan-proposal-actions">
				<button
					type="button"
					className="plan-proposal-revise"
					data-plugin-approval-answer="decline"
					disabled={working}
					onClick={(event) => answer(event, "decline")}
				>
					Decline
				</button>
				<button
					type="button"
					className="plan-proposal-revise"
					data-plugin-approval-answer="always"
					disabled={working}
					title="Agent-written plugins run without asking. Turn off in Settings, Mods."
					onClick={(event) => answer(event, "always")}
				>
					Always approve plugins
				</button>
				<button
					type="button"
					className="plan-proposal-approve"
					data-plugin-approval-answer="approve"
					disabled={working}
					onClick={(event) => answer(event, "approve")}
				>
					{working ? "Starting..." : "Approve"}
				</button>
			</div>
		</section>
	);
}

/** The cards waiting for the person, above the composer's corner of the window. */
export function PluginApprovalCards() {
	const current = useCustomizations();
	if (current.source !== "desktop") return null;
	const waiting = current.snapshot.pluginApprovals ?? [];
	if (!waiting.length) return null;
	return (
		<div
			data-plugin-approvals
			style={{
				position: "fixed",
				right: 16,
				bottom: 120,
				width: "min(440px, calc(100vw - 32px))",
				display: "grid",
				gap: 8,
				zIndex: 70,
			}}
		>
			{waiting.map((request) => (
				<Card key={request.id} request={request} />
			))}
		</div>
	);
}
