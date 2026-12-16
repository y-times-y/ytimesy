ytimesy.on("action", async ({ slot }) => {
	if (slot === "show") await ytimesy.overlay.show("timer");
});
