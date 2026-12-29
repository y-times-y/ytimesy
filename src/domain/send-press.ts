/**
 * Whether the Send button takes a press. A message that cannot go yet for a
 * reason the page can name (no plan, no GitHub) still does: the press says
 * what is missing and keeps the text, as Enter does. A dead button said
 * nothing on a phone, where its tooltip never shows.
 */
export function sendTakesPress(input: {
	readonly text: string;
	readonly canSend: boolean;
	readonly blocked: boolean;
}) {
	return input.canSend || (input.blocked && input.text.trim() !== "");
}
