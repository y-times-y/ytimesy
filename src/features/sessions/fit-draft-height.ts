/** Sizes the composer to its text. Self-contained: the first-paint draft script inlines it. */
export function fitDraftHeight(input: HTMLTextAreaElement) {
	input.style.height = "auto";
	if (!input.value) {
		input.dataset.expanded = "false";
		return;
	}
	if (input.value && input.scrollHeight > 36) {
		input.dataset.expanded = "true";
	}
	input.style.height = `${input.scrollHeight}px`;
}

/**
 * Sizes the composer after its text went from `previous`, which it was sized
 * for, to what it holds now. Text added at the end never makes the box shorter,
 * so a key that fits needs no new size; sizing it anyway shrinks the box to one
 * line and back, and each key waits for two layouts of the whole page.
 */
export function refitDraftHeight(input: HTMLTextAreaElement, previous: string) {
	const fits =
		previous !== "" &&
		input.value.startsWith(previous) &&
		input.scrollHeight <= input.clientHeight;
	if (!fits) fitDraftHeight(input);
}
