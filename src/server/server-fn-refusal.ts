/** What Postgres says for a value that is no uuid, number or date (SQLSTATE 22P02). */
const UNREADABLE_VALUE = "22P02";

const words = (text: string, status: number) => new Response(text, { status });

/**
 * A server function's failure as its caller gets it: input the function cannot
 * read is refused in plain words (a project that is only on the person's
 * computer has no id the server knows), never with the validator's or the
 * database's own text. Anything else passes unchanged.
 */
export function serverFnRefusal(error: unknown): unknown {
	if (!error || typeof error !== "object") return error;
	const { name, issues, code, cause } = error as {
		name?: unknown;
		issues?: unknown;
		code?: unknown;
		cause?: unknown;
	};
	if ((name === "ZodError" || name === "$ZodError") && Array.isArray(issues))
		return issues.some(
			(issue: { path?: readonly unknown[] }) =>
				issue.path?.at(-1) === "projectId",
		)
			? words("Project is not available.", 404)
			: words("This request is not valid.", 400);
	if (
		code === UNREADABLE_VALUE ||
		(cause as { code?: unknown } | null | undefined)?.code === UNREADABLE_VALUE
	)
		return words("This request is not valid.", 400);
	return error;
}
