const quoted = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** A scripted model's file write, as an agent does it: with bash, its only file tool. */
export const writeFileCall = (path: string, content: string) => ({
	name: "bash",
	input: {
		command: `mkdir -p "$(dirname ${quoted(path)})" && printf %s ${quoted(content)} > ${quoted(path)}`,
	},
});
