/**
 * A CA certificate with real line breaks. systemd keeps `\n` as two characters
 * inside a quoted EnvironmentFile value, and a one-line secret stores its line
 * breaks that way too: pg cannot read such a certificate and every connection
 * fails with "self-signed certificate in certificate chain" (the origin's web
 * server, 2026-12-02).
 */
export function databaseCa(ca: string | null | undefined) {
	if (!ca) return undefined;
	const text = ca.trim();
	return text.includes("\n") ? text : text.replace(/\\n/g, "\n");
}
