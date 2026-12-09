// Four designed inline "html" artifacts, authored as the reference the prompt describes
// (src/domain/artifact.ts, artifactInstructions): they use only the built-in kit (--yt-* tokens, .yt-*
// classes, yt.spark), one accent plus status colours, labelled values, annotation on the point that
// matters, whitespace for grouping, and a stack below 560px. They are the quality bar for what a model
// writes in an html artifact.

const head = (css: string) =>
	`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body>`;

const BASE = `
body{padding:18px}
.k{font:600 10.5px/1 var(--yt-font);letter-spacing:.08em;text-transform:uppercase;color:var(--yt-muted)}
.h{font:600 14px/1.3 var(--yt-font);letter-spacing:-.005em}
.s{font-size:12.5px;line-height:1.5;color:var(--yt-text-2)}
`;

export const FLOW_HTML = `${head(`${BASE}
.flow{display:grid;grid-template-columns:minmax(0,1fr) 78px minmax(0,1fr) 78px minmax(0,1fr);align-items:stretch}
.step{display:flex;flex-direction:column;gap:10px;padding:16px}
.top{display:flex;align-items:center;justify-content:space-between}
.n{width:22px;height:22px;border-radius:7px;display:grid;place-items:center;font:600 11px var(--yt-mono);color:var(--yt-accent);background:color-mix(in srgb,var(--yt-accent) 14%,transparent);border:1px solid color-mix(in srgb,var(--yt-accent) 32%,transparent)}
.link{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:var(--yt-muted);font:500 10.5px/1.2 var(--yt-mono);text-align:center}
.link svg.hz{width:100%;height:14px;overflow:visible}.link svg.v{display:none}
.foot{display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px;margin-top:16px;padding-top:14px;border-top:1px solid var(--yt-border)}
.bar{flex:1;min-width:160px;height:6px;border-radius:99px;background:var(--yt-surface-2);display:flex;overflow:hidden;gap:2px}
.bar i{display:block;height:100%}
@media(max-width:560px){body{padding:14px}.flow{grid-template-columns:1fr}.link{flex-direction:row;padding:6px 0;gap:10px}.link svg.hz{display:none}.link svg.v{display:block;width:12px;height:16px}.step{padding:12px 14px;gap:6px}.flow .s:last-child{display:none}.foot{margin-top:12px;padding-top:12px}}
`)}
<div class="flow">
 <div class="yt-card step"><div class="top"><span class="n">1</span><span class="yt-pill info">Client</span></div><div class="h">Browser</div><div class="s">Sends the request with the session cookie. Reuses the open connection, so no new handshake.</div><div class="yt-mono s" style="color:var(--yt-muted)">GET /api/threads</div></div>
 <div class="link"><span>HTTPS</span><svg class="hz" viewBox="0 0 60 14" preserveAspectRatio="none"><path d="M0 7h54M48 2l6 5-6 5" fill="none" stroke="var(--yt-muted)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg><svg class="v" viewBox="0 0 14 18" aria-hidden="true"><path d="M7 0v15M2 10l5 6 5-6" fill="none" stroke="var(--yt-muted)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg><span>~12 ms</span></div>
 <div class="yt-card step"><div class="top"><span class="n">2</span><span class="yt-pill good">Edge</span></div><div class="h">Worker at the edge</div><div class="s">Checks the session, rate limits, then asks the database only for what the page needs.</div><div class="yt-mono s" style="color:var(--yt-muted)">auth, limit, route</div></div>
 <div class="link"><span>pooled SQL</span><svg class="hz" viewBox="0 0 60 14" preserveAspectRatio="none"><path d="M0 7h54M48 2l6 5-6 5" fill="none" stroke="var(--yt-muted)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg><svg class="v" viewBox="0 0 14 18" aria-hidden="true"><path d="M7 0v15M2 10l5 6 5-6" fill="none" stroke="var(--yt-muted)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg><span>~9 ms</span></div>
 <div class="yt-card step"><div class="top"><span class="n">3</span><span class="yt-pill warn">Origin</span></div><div class="h">Database</div><div class="s">Runs one indexed query and returns the rows. The slowest step, so it gets cached next.</div><div class="yt-mono s" style="color:var(--yt-muted)">SELECT ... LIMIT 50</div></div>
</div>
<div class="foot"><span class="k">Round trip</span><span class="yt-num" style="font:650 18px var(--yt-font);letter-spacing:-.02em">38 ms</span><div class="bar" role="img" aria-label="Time split: browser 12, edge 9, database 17 ms"><i style="flex:12;background:var(--yt-c1)"></i><i style="flex:9;background:var(--yt-c2)"></i><i style="flex:17;background:var(--yt-c3)"></i></div><span class="yt-muted">Database is 45% of the total</span></div>
</body></html>`;

export const BOARD_HTML = `${head(`${BASE}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.tile{display:flex;flex-direction:column;gap:6px;padding:14px 16px 10px}
.v{display:flex;align-items:center;flex-wrap:wrap;gap:0}
.v{font:650 28px/1.1 var(--yt-font);letter-spacing:-.03em;font-variant-numeric:tabular-nums}
.d{display:inline-flex;align-items:center;gap:3px;margin-left:8px;padding:1px 7px;border-radius:99px;font:550 11.5px/1.5 var(--yt-font);vertical-align:5px}
.d{--t:var(--yt-good);color:color-mix(in srgb,var(--t) 80%,var(--yt-text));background:color-mix(in srgb,var(--t) 14%,transparent);border:1px solid color-mix(in srgb,var(--t) 30%,transparent)}
.d.bad{--t:var(--yt-bad)}
.d svg{width:9px;height:9px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.tile .yt-spark{height:30px;margin-top:4px}
.tbl{margin-top:12px;padding:6px 16px 8px}
.tbl .yt-table td:first-child{font-weight:500}
.tbl .yt-table th{font-size:10.5px}
`)}
<div class="tiles">
 <div class="yt-card tile"><span class="yt-label">Requests per minute</span><div class="v">12.4k<span class="d"><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M5 8.5V1.5M2 4.5l3-3 3 3"/></svg>8%</span></div><div data-yt-spark="[8,9,8.5,10,9.4,11,10.2,11.8,12.4]" data-yt-color="var(--yt-c1)"></div></div>
 <div class="yt-card tile"><span class="yt-label">p95 latency</span><div class="v">184 ms<span class="d"><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M5 1.5v7M2 5.5l3 3 3-3"/></svg>12%</span></div><div data-yt-spark="[260,240,252,230,214,205,198,190,184]" data-yt-color="var(--yt-c2)"></div></div>
 <div class="yt-card tile"><span class="yt-label">Error rate</span><div class="v">0.42%<span class="d bad"><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M5 8.5V1.5M2 4.5l3-3 3 3"/></svg>0.1 pt</span></div><div data-yt-spark="[0.2,0.25,0.22,0.3,0.28,0.34,0.4,0.38,0.42]" data-yt-color="var(--yt-c3)"></div></div>
</div>
<div class="yt-card tbl"><table class="yt-table"><thead><tr><th>Service</th><th>Status</th><th class="num">p95</th><th class="num">Uptime</th></tr></thead><tbody>
<tr><td>API edge</td><td><span class="yt-pill good">Healthy</span></td><td class="num yt-mono">96 ms</td><td class="num">99.99%</td></tr>
<tr><td>Realtime</td><td><span class="yt-pill good">Healthy</span></td><td class="num yt-mono">41 ms</td><td class="num">99.97%</td></tr>
<tr><td>Search index</td><td><span class="yt-pill warn">Degraded</span></td><td class="num yt-mono">612 ms</td><td class="num">99.2%</td></tr>
<tr><td>Email worker</td><td><span class="yt-pill bad">Down</span></td><td class="num yt-mono">-</td><td class="num">97.1%</td></tr>
</tbody></table></div>
</body></html>`;

export const COMPARE_HTML = `${head(`${BASE}
.cmp{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.col{display:flex;flex-direction:column;gap:12px;padding:16px}
.big{font:650 34px/1 var(--yt-font);letter-spacing:-.035em;font-variant-numeric:tabular-nums}
.big small{font:500 13px var(--yt-font);letter-spacing:0;color:var(--yt-muted);margin-left:4px}
.seg{display:flex;height:10px;border-radius:99px;overflow:hidden;gap:2px;background:var(--yt-surface-2)}
.seg i{display:block;height:100%}
.rows{display:flex;flex-direction:column;gap:7px}
.r{display:grid;grid-template-columns:10px 1fr auto;align-items:center;gap:8px;font-size:12.5px;color:var(--yt-text-2)}
.r i{width:8px;height:8px;border-radius:3px}
.r b{font:600 12.5px var(--yt-mono);color:var(--yt-text)}
.r.hot{color:var(--yt-text)}
.note{display:flex;gap:12px;align-items:flex-start;margin-top:12px;padding:12px 16px;border-radius:var(--yt-radius);background:color-mix(in srgb,var(--yt-accent) 8%,transparent);border:1px solid color-mix(in srgb,var(--yt-accent) 26%,transparent)}
.note svg{flex:none;margin-top:2px}
.after .big{color:var(--yt-good)}
@media(max-width:560px){.cmp{grid-template-columns:1fr}body{padding:14px}}
`)}
<div class="cmp">
 <div class="yt-card col"><div style="display:flex;justify-content:space-between;align-items:center"><span class="k">Before</span><span class="yt-pill neutral">Per keystroke</span></div>
  <div class="big">840<small>ms p95</small></div>
  <div class="seg" role="img" aria-label="Before: network 120, parse 90, validate 410, render 220 ms"><i style="flex:120;background:var(--yt-c1)"></i><i style="flex:90;background:var(--yt-c4)"></i><i style="flex:410;background:var(--yt-bad)"></i><i style="flex:220;background:var(--yt-c3)"></i></div>
  <div class="rows"><div class="r"><i style="background:var(--yt-c1)"></i>Network<b>120</b></div><div class="r"><i style="background:var(--yt-c4)"></i>Parse<b>90</b></div><div class="r hot"><i style="background:var(--yt-bad)"></i>Validate<b>410</b></div><div class="r"><i style="background:var(--yt-c3)"></i>Render<b>220</b></div></div></div>
 <div class="yt-card col after"><div style="display:flex;justify-content:space-between;align-items:center"><span class="k">After</span><span class="yt-pill good">On blur and submit</span></div>
  <div class="big">310<small>ms p95</small></div>
  <div class="seg" role="img" aria-label="After: network 120, parse 90, validate 40, render 60 ms"><i style="flex:120;background:var(--yt-c1)"></i><i style="flex:90;background:var(--yt-c4)"></i><i style="flex:40;background:var(--yt-good)"></i><i style="flex:60;background:var(--yt-c3)"></i></div>
  <div class="rows"><div class="r"><i style="background:var(--yt-c1)"></i>Network<b>120</b></div><div class="r"><i style="background:var(--yt-c4)"></i>Parse<b>90</b></div><div class="r hot"><i style="background:var(--yt-good)"></i>Validate<b>40</b></div><div class="r"><i style="background:var(--yt-c3)"></i>Render<b>60</b></div></div></div>
</div>
<div class="note"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="var(--yt-accent)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6.2"/><path d="M8 7.4v3.6M8 5v.1"/></svg><div class="s"><b style="color:var(--yt-text)">Validation fell from 410 to 40 ms, 70% of the total gain.</b> Checking on blur instead of every keystroke frees the main thread; render also drops because it no longer repaints per key.</div></div>
</body></html>`;

export const LAUNCH_HTML = `${head(`${BASE}
.top{display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;margin-bottom:14px}
.prog{flex:1;min-width:140px;display:flex;gap:3px}
.prog i{flex:1;height:5px;border-radius:99px;background:var(--yt-surface-2)}
.prog i.on{background:var(--yt-good)}.prog i.now{background:var(--yt-accent)}
.tl{list-style:none;margin:0;padding:0;display:flex;flex-direction:column}
.tl li{position:relative;display:grid;grid-template-columns:46px 16px minmax(0,1fr) auto;column-gap:14px;padding-bottom:16px}
.tl li:last-child{padding-bottom:0}
.tl li:not(:last-child):before{content:"";position:absolute;left:73px;top:20px;bottom:2px;width:1px;background:var(--yt-border)}
.tl li.done:not(:last-child):before{background:color-mix(in srgb,var(--yt-good) 50%,transparent)}
.when{padding-top:1px;text-align:right;font:500 12px var(--yt-mono);color:var(--yt-muted)}
.dot{box-sizing:border-box;width:16px;height:16px;margin-top:1px;border-radius:50%;border:1.5px solid var(--yt-border);background:var(--yt-bg)}
.done .dot{background:var(--yt-good);border-color:var(--yt-good)}
.now .dot{border-color:var(--yt-accent);box-shadow:0 0 0 4px color-mix(in srgb,var(--yt-accent) 22%,transparent),inset 0 0 0 3px var(--yt-accent)}
.t{font:600 13.5px/1.35 var(--yt-font)}.todo .t{color:var(--yt-text-2)}
.d{margin-top:2px;font-size:12.5px;line-height:1.5;color:var(--yt-muted)}
@media(max-width:560px){body{padding:14px}.tl li{grid-template-columns:38px 16px minmax(0,1fr);column-gap:10px}.tl li:not(:last-child):before{left:55px}.tl .yt-pill{display:none}}
`)}
<div class="top"><span class="k">Launch week</span><div class="prog" role="img" aria-label="3 of 6 steps done"><i class="on"></i><i class="on"></i><i class="on"></i><i class="now"></i><i></i><i></i></div><span class="yt-muted yt-num">3 of 6 done</span></div>
<ol class="tl">
 <li class="done"><span class="when">Mon</span><span class="dot"></span><div><div class="t">Feature freeze</div><div class="d">Release branch cut, only fixes land after this.</div></div><span class="yt-pill good">Done</span></li>
 <li class="done"><span class="when">Tue</span><span class="dot"></span><div><div class="t">Load test at 5x traffic</div><div class="d">p95 held under 200 ms, one slow query fixed.</div></div><span class="yt-pill good">Done</span></li>
 <li class="done"><span class="when">Wed</span><span class="dot"></span><div><div class="t">Docs and changelog</div><div class="d">Migration guide reviewed by support.</div></div><span class="yt-pill good">Done</span></li>
 <li class="now"><span class="when">Thu</span><span class="dot"></span><div><div class="t">Launch post and release</div><div class="d">Post at 9:00 Pacific, release goes out ten minutes before.</div></div><span class="yt-pill info">Today</span></li>
 <li class="todo"><span class="when">Fri</span><span class="dot"></span><div><div class="t">Watch errors, answer replies</div><div class="d">Two people on call until the weekend.</div></div><span class="yt-pill neutral">Next</span></li>
 <li class="todo"><span class="when">Mon</span><span class="dot"></span><div><div class="t">Retro</div></div><span class="yt-pill neutral">Planned</span></li>
</ol>
</body></html>`;

/** A stress test, not a reference: fixed widths, a nowrap row of three wide cards and a long pill. The kit must still keep it inside the frame. */
export const STRESS_HTML = `${head("body{padding:0}.row{display:flex;flex-wrap:nowrap;gap:12px;margin:0 -8px}.c{width:340px;padding:16px;background:var(--yt-surface);border:1px solid var(--yt-border);border-radius:10px}.c.hot{border-left:4px solid var(--yt-accent)}.p{display:inline-block;white-space:nowrap;padding:3px 9px;border-radius:99px;background:var(--yt-surface-2);font-size:12px}")}
<div class="row">
 <div class="c hot"><b>Cloudflare Workers</b><div class="yt-kv"><span>Cost</span><span class="p">Hobby free (non-commercial), Pro $20/user/month</span></div><div class="yt-kv"><span>Speed</span><span class="yt-pill good">Fastest, global edge, no cold start</span></div></div>
 <div class="c"><b>Vercel</b><div class="yt-kv"><span>Cost</span><span>$20 per user</span></div><div class="yt-kv"><span>Speed</span><span>Fast CDN</span></div></div>
 <div class="c"><b>Fly.io</b><div class="yt-kv"><span>Cost</span><span>Pay as you go</span></div><div class="yt-kv"><span>Speed</span><span>Regional</span></div></div>
</div>
</body></html>`;

export const DESIGNED_HTML: [string, string, string][] = [
	["flow", "Request flow", FLOW_HTML],
	["board", "Service board", BOARD_HTML],
	["compare", "Before and after", COMPARE_HTML],
	["launch", "Launch timeline", LAUNCH_HTML],
	["stress", "Overflow stress test", STRESS_HTML],
];
