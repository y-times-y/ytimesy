/** Opens the model picker if needed and picks the plan's model; true once the composer shows it. */
export const PICK_TERRA = `(() => {
	const select = document.querySelector('#session-harness-select');
	if (/terra/i.test(select?.textContent || '')) return true;
	const option = [...document.querySelectorAll('[data-model-option]')].find((e) => /terra/i.test(e.title || e.textContent));
	if (option) option.click();
	else {
		// The picker opens on a source: the plan's is the one asked for.
		const plan = document.querySelector('button[title$="ChatGPT subscription"]');
		if (!document.querySelector('.model-picker-catalog')) select?.click();
		else if (plan && plan.getAttribute('aria-pressed') !== 'true') plan.click();
	}
	return false;
})()`;
