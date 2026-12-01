import { useMutation } from "@tanstack/react-query";
import { CircleCheck, KeyRound } from "lucide-react";
import { desktopBridge, type LocalChatsState } from "#/domain/desktop-bridge";
import { foundLoginRows } from "#/domain/local-logins-view";

/**
 * Logins this computer already has (the Codex and Grok CLIs, an xAI key in
 * the environment). The app only looked for them; "Use it" is what reads one,
 * and it goes to this computer's keychain, never to ytimesy.
 */
export function FoundLoginRows({ state }: { state: LocalChatsState }) {
	const use = desktopBridge()?.local?.useLogin;
	const taking = useMutation({
		mutationFn: async (source: Parameters<NonNullable<typeof use>>[0]) => {
			await use?.(source);
		},
	});
	return foundLoginRows(state.logins, state.providers).map((row) => (
		<li
			className="settings-row"
			data-kind="found-login"
			data-login={row.key}
			key={row.key}
		>
			<div className="settings-row-main">
				<span className="settings-row-icon">
					{row.use ? <CircleCheck size={16} /> : <KeyRound size={16} />}
				</span>
				<div className="settings-row-text">
					<span className="settings-row-title">{row.title}</span>
					<span className="settings-row-meta">
						{taking.isError ? taking.error.message : row.status}
					</span>
				</div>
			</div>
			{row.use && use ? (
				<div className="settings-row-actions">
					<button
						type="button"
						className="settings-secondary"
						disabled={taking.isPending}
						onClick={() => row.use && taking.mutate(row.use)}
					>
						{taking.isPending ? "Using…" : "Use it"}
					</button>
				</div>
			) : null}
		</li>
	));
}
