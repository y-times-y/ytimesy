const quote = (text) =>
	text
		.split("\n")
		.map((line) => "> " + line)
		.join("\n");

ytimesy.on("action", async ({ slot, selection }) => {
	if (!selection || !selection.text) return;
	const text =
		slot === "explain"
			? "Explain this part more simply, with a small example:\n\n" +
				quote(selection.text) +
				"\n"
			: quote(selection.text) + "\n\n";
	try {
		await ytimesy.composer.insert(text);
	} catch {
		// No message box on screen: nothing to do.
	}
});
