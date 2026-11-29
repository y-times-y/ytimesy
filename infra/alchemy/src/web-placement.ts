/**
 * Where the web Worker runs: next to its stage's database (Hyperdrive's
 * origin, the Supabase pooler), not where smart placement guesses. Smart
 * placement ran production in Singapore (cf-placement: remote-SIN,
 * 2026-11-29) while the database is in us-east-2, so every query of a send,
 * a Stop or a chat read was a ~220 ms round trip. Static assets are still
 * served from the visitor's location.
 */
export const WEB_PLACEMENT = {
	development: { mode: "targeted", region: "aws:us-west-2" },
	production: { mode: "targeted", region: "aws:us-east-2" },
} as const;
