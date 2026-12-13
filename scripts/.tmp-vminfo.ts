import { Freestyle } from "freestyle";

const fs = new Freestyle({ apiKey: process.env.FREESTYLE_API_KEY! });
for (const id of process.argv.slice(2)) {
	const d: any = await fs.vms.ref(id).data();
	const {
		state,
		idleTimeoutSeconds,
		lastNetworkActivity,
		maxRunSeconds,
		resources,
		createdAt,
		...rest
	} = d;
	console.log(
		id,
		JSON.stringify({
			state,
			idleTimeoutSeconds,
			lastNetworkActivity,
			maxRunSeconds,
			resources,
			createdAt,
			keys: Object.keys(rest),
		}),
	);
}
