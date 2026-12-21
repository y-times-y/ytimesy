// Cost model for the spike (prices from developers.cloudflare.com, fetched 2026-12-02).
//   node scripts/spike-device-hub/cost-model.mjs
const DAY = 86400,
	MONTH = 30 * DAY;
const P = {
	workerReqIncl: 10e6,
	workerReqPerM: 0.3,
	cpuInclMs: 30e6,
	cpuPerMMs: 0.02, // Workers Paid (standard)
	doReqIncl: 1e6,
	doReqPerM: 0.15,
	doGbsIncl: 400_000,
	doGbsPerM: 12.5, // Durable Objects
	wsRatio: 20,
	mem: 0.125, // 20:1 incoming message billing; 128 MB
};
const over = (v, incl, perM) => (Math.max(0, v - incl) / 1e6) * perM;
const usd = (n) => "$" + n.toFixed(n < 10 ? 2 : 0);

function today(n, cpuMsPerReq = 1.5) {
	// 20 s register heartbeat + 3 s claim poll, HTTP to the edge Worker, all month
	const reqs = n * (MONTH / 20 + MONTH / 3);
	const cost =
		over(reqs, P.workerReqIncl, P.workerReqPerM) +
		over(reqs * cpuMsPerReq, P.cpuInclMs, P.cpuPerMMs);
	return { requests: reqs, dbQueriesPerSec: reqs / MONTH, cost };
}
function longPoll(n, cpuMsPerReq = 1.5) {
	// first-word branch: held POST /box/v1/device/wait (20 s) re-armed back to back + 20 s register; each wait re-checks the queue every 1 s
	const waits = MONTH / 20;
	const reqs = n * (waits + MONTH / 20);
	const dbq = n * (waits * 20 + MONTH / 20);
	const cost =
		over(reqs, P.workerReqIncl, P.workerReqPerM) +
		over(reqs * cpuMsPerReq, P.cpuInclMs, P.cpuPerMMs);
	return { requests: reqs, dbQueriesPerSec: dbq / MONTH, cost };
}
function hub(
	n,
	{
		connectsPerDay = 10,
		heartbeatMin = 5,
		activeMinPerDay = 0,
		framesPerSec = 2,
		opsPerActiveHour = 60,
	} = {},
) {
	const connects = n * connectsPerDay * 30;
	const heartbeats = n * (MONTH / (heartbeatMin * 60));
	const activeSec = n * activeMinPerDay * 60 * 30;
	const frames = activeSec * framesPerSec;
	const reads = n * (activeMinPerDay / 60) * 30 * opsPerActiveHour;
	const doReqs = connects + reads + (heartbeats + frames) / P.wsRatio;
	const workerReqs = connects + reads;
	const gbs = activeSec * P.mem + heartbeats * 0.01 * P.mem; // each heartbeat wake ~10 ms of wall clock
	const cost =
		over(doReqs, P.doReqIncl, P.doReqPerM) +
		over(gbs, P.doGbsIncl, P.doGbsPerM) +
		over(workerReqs, P.workerReqIncl, P.workerReqPerM);
	return {
		doRequests: doReqs,
		gbSeconds: gbs,
		cost,
		dbWritesPerSec: heartbeats / MONTH,
	};
}

const rows = [];
for (const n of [1000, 10000]) {
	const t = today(n),
		l = longPoll(n);
	rows.push([
		`${n} computers, today (20 s register + 3 s claim)`,
		(t.requests / 1e6).toFixed(0) + "M Worker req",
		t.dbQueriesPerSec.toFixed(0) + " db qps",
		usd(t.cost),
	]);
	rows.push([
		`${n} computers, first-word long poll (20 s wait, 1 s re-check)`,
		(l.requests / 1e6).toFixed(0) + "M Worker req",
		l.dbQueriesPerSec.toFixed(0) + " db qps",
		usd(l.cost),
	]);
	for (const a of [0, 10, 60]) {
		const h = hub(n, { activeMinPerDay: a });
		rows.push([
			`${n} computers, held hub socket, readers ${a} min/day each`,
			(h.doRequests / 1e6).toFixed(2) +
				"M DO req, " +
				(h.gbSeconds / 1e6).toFixed(2) +
				"M GB-s",
			h.dbWritesPerSec.toFixed(1) + " db writes/s",
			usd(h.cost),
		]);
	}
}
for (const r of rows) console.log(r.join(" | "));
