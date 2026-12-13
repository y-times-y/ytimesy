import { Freestyle } from "freestyle";

const fs = new Freestyle({ apiKey: process.env.FREESTYLE_API_KEY! });
const r: any = await fs.vms
	.ref(process.argv[2])
	.exec({
		command: process.argv[3],
		linuxUser: "root",
		timeoutMs: 60000,
	} as never);
console.log(r.stdout);
if (r.stderr) console.error(r.stderr);
