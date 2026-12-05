import { RefreshCw } from "lucide-react";
import { CLI_IDS, CLI_INFO, type CliId } from "#/domain/cli-tools";
import { cliRowView } from "#/domain/cli-tools-view";
import { SubscriptionMark } from "../sessions/subscription-mark";
import {
	dismissCliResult,
	refreshCliTools,
	updateCliTool,
	useCliTools,
} from "./cli-tools-store";

const BRAND: Record<CliId, "claude" | "codex" | "grok"> = {
	claude: "claude",
	codex: "codex",
	grok: "grok",
};

/**
 * Settings › This computer › Command line tools: one row per CLI with its
 * version and one state. The three rows are reserved from the first paint
 * (same height as the real ones), so the answer from the app fills them in
 * without moving anything. Lazy: loaded only inside the desktop app.
 */
export default function CliToolsSection() {
	const tools = useCliTools();
	const byId = new Map(tools.state?.tools.map((tool) => [tool.id, tool]));
	return (
		<section className="settings-section" data-kind="cli-tools">
			<header className="settings-section-head">
				<div>
					<h3>Command line tools</h3>
					<p title="Found on this computer. Nothing about them is sent to ytimesy.">
						Found on this computer.
					</p>
				</div>
				<button
					type="button"
					className="settings-secondary"
					aria-label="Check again"
					title="Check again"
					disabled={tools.busy !== null}
					onClick={() => void refreshCliTools()}
				>
					<RefreshCw size={14} strokeWidth={1.7} aria-hidden="true" />
				</button>
			</header>
			<ul className="settings-group">
				{CLI_IDS.map((id) => {
					const tool = byId.get(id);
					const view = tool
						? cliRowView(tool, {
								busy: tools.busy === id,
								line: tools.busy === id ? tools.line : null,
							})
						: null;
					const failed =
						tools.result && tools.result.id === id && !tools.result.ok
							? tools.result
							: null;
					return (
						<li
							key={id}
							className="settings-row"
							aria-label={CLI_INFO[id].name}
							data-cli={id}
						>
							<div className="settings-row-main">
								<span className="settings-row-icon">
									<SubscriptionMark brand={BRAND[id]} size={18} />
								</span>
								<div className="settings-row-text">
									<span className="settings-row-title">
										{CLI_INFO[id].name}
									</span>
									<span
										className="settings-row-meta"
										title={view?.metaTitle}
										data-cli-meta
									>
										{view ? view.meta : "Checking…"}
									</span>
								</div>
							</div>
							<div className="settings-row-actions">
								{view?.badge ? (
									<span className="settings-badge" data-tone={view.badge.tone}>
										{view.badge.label}
									</span>
								) : null}
								{view?.action ? (
									<button
										type="button"
										className="settings-secondary"
										disabled={view.action.disabled || tools.busy !== null}
										title={tool?.command ? `Runs: ${tool.command}` : undefined}
										onClick={() => void updateCliTool(id)}
									>
										{view.action.label}
									</button>
								) : null}
							</div>
							{failed ? (
								<p
									role="alert"
									className="local-error"
									title={failed.manualCommand}
									data-cli-error
								>
									{failed.message}
									{failed.manualCommand ? (
										<>
											{" "}
											<code className="settings-chip">
												{failed.manualCommand}
											</code>
										</>
									) : null}{" "}
									<button
										type="button"
										className="settings-secondary"
										onClick={dismissCliResult}
									>
										Dismiss
									</button>
								</p>
							) : null}
						</li>
					);
				})}
			</ul>
		</section>
	);
}
