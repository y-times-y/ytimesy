import { shownError } from "#/lib/shown-error";

/** One plain line under a Settings section, with Try again where reading again can help. */
export function ProblemLine({
	text,
	onRetry,
}: {
	readonly text: string | null | undefined;
	readonly onRetry?: () => void;
}) {
	if (!text) return null;
	return (
		<p role="alert">
			{text}
			{onRetry ? (
				<button type="button" className="settings-retry" onClick={onRetry}>
					Try again
				</button>
			) : null}
		</p>
	);
}

/** A failure as a Settings section shows it: never the server's raw text (shownError). */
export function SettingsProblem({
	error,
	fallback,
	onRetry,
}: {
	readonly error: unknown;
	/** Said when the failure has no words of its own. */
	readonly fallback?: string;
	readonly onRetry?: () => void;
}) {
	return <ProblemLine text={shownError(error, fallback)} onRetry={onRetry} />;
}
