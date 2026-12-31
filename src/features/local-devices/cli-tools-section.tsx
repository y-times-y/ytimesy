import { RefreshCw } from "lucide-react";
import { CLI_IDS, CLI_INFO } from "#/domain/cli-tools";
import {
	cliRowView,
	ONLY_CLAUDE_UPDATES,
	planRows,
} from "#/domain/cli-tools-view";
import { desktopBridge, type LocalChatsState } from "#/domain/desktop-bridge";
import { SubscriptionMark } from "../sessions/subscription-mark";
import { SettingsSwitch } from "../workspace/settings-switch";
import {
	dismissCliResult,
	refreshCliTools,
	setCliAutoUpdate,
	updateCliTool,
	useCliTools,
} from "./cli-tools-store";

const AUTO_UPDATE_TITLE =
	"When a new model needs a newer Claude Code, ytimesy updates it while no Claude thread is running.";

/**
 * Settings › This computer › Command line tools: Claude Code with its version
 * and one state, whether it updates by itself, and whether the plans that need
 * no program are signed in. The rows are reserved from the first paint (same
 * height as the real ones), so the app's answer fills them in without moving
 * anything. An older app has no automatic updates: that row is not there.
 * Lazy: loaded only inside the desktop app.
 */
export default function CliToolsSection({
	computer,
}: {
	computer: Pick<LocalChatsState, "providers" | "logins">;
}) {
	const tools = useCliTools();
	const byId = new Map(tools.state?.tools.map((tool) => [tool.id, tool]));
	return (
		<section className="settings-section" data-kind="cli-tools">
			<header className="settings-section-head">
				<div>
					<h3>Command line tools</h3>
					<p title="Nothing about them is sent to ytimesy.">
						{ONLY_CLAUDE_UPDATES}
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
						? cliRowView(
								tool,
								{
									busy: tools.busy === id,
									line: tools.busy === id ? tools.line : null,
								},
								tools.state?.autoUpdate,
							)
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
									<SubscriptionMark brand={id} size={18} />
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
										{view?.command ? (
											<>
												{" "}
												<code className="settings-chip">{view.command}</code>
											</>
										) : null}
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
				{desktopBridge()?.local?.cliTools?.setAutoUpdate ? (
					<li className="settings-row" data-cli-auto-update>
						<div className="settings-row-text">
							<label
								htmlFor="claude-auto-update"
								className="settings-row-title"
								title={AUTO_UPDATE_TITLE}
							>
								Update Claude Code automatically
							</label>
							<span className="settings-row-meta" title={AUTO_UPDATE_TITLE}>
								When a new model needs it.
							</span>
						</div>
						<div className="settings-row-actions">
							<SettingsSwitch
								id="claude-auto-update"
								size="sm"
								checked={tools.state?.autoUpdate?.on}
								aria-label="Update Claude Code automatically"
								onCheckedChange={(on) => void setCliAutoUpdate(on)}
							/>
						</div>
					</li>
				) : null}
				{planRows(computer).map((plan) => (
					<li
						key={plan.id}
						className="settings-row"
						aria-label={plan.title}
						data-plan={plan.id}
					>
						<div className="settings-row-main">
							<span className="settings-row-icon">
								<SubscriptionMark brand={plan.id} size={18} />
							</span>
							<div className="settings-row-text">
								<span className="settings-row-title">{plan.title}</span>
								<span className="settings-row-meta">{plan.meta}</span>
							</div>
						</div>
					</li>
				))}
			</ul>
		</section>
	);
}
