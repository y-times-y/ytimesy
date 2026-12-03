/**
 * A link a third party chose (a commit status's target URL, a check run's
 * details URL) is shown as an `<a href>`: only http(s) may be one, so a
 * `javascript:` or `data:` value never becomes a script link in the app's
 * origin.
 */
export function webUrlOrNull(value: string | null | undefined): string | null {
	if (!value || value.length > 2048) return null;
	try {
		const url = new URL(value.trim());
		return url.protocol === "https:" || url.protocol === "http:"
			? url.href
			: null;
	} catch {
		return null;
	}
}
