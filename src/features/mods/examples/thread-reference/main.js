ytimesy.on("action", async ({ slot, thread }) => {
	if (slot !== "reference" || !thread) return;
	const text =
		'Read the thread "' +
		thread.title +
		'" (id ' +
		thread.id +
		") first and build on what it found.";
	try {
		await ytimesy.composer.insert(text);
	} catch {
		// No message box on screen: nothing to do.
	}
});
