// Rooftop, night, wind. Everything here is drawn from code: no images.
const INK='#0b0b0c',PAPER='#f7f6f2',RED='#d8102a';
const still=matchMedia('(prefers-reduced-motion: reduce)').matches;
const cv=document.getElementById('c'),X=cv.getContext('2d');
let W,H,S,D,layers={},lit=[],T=0;
const sfxPaths={};for(const k in SFX)sfxPaths[k]=SFX[k].map(d=>new Path2D(d));
function rng(s){return()=>{s|=0;s=s+0x6D2B79F5|0;let t=Math.imul(s^s>>>15,1|s);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
const TAU=Math.PI*2,sin=Math.sin,cos=Math.cos,lerp=(a,b,t)=>a+(b-a)*t,clamp=(v,a,b)=>Math.min(b,Math.max(a,v));

// ---- pens
function smooth(p,close,path=new Path2D()){
  const n=p.length,g=i=>close?p[(i+n)%n]:p[clamp(i,0,n-1)];
  path.moveTo(...p[0]);
  for(let i=0;i<(close?n:n-1);i++){const a=g(i-1),b=g(i),c=g(i+1),d=g(i+2);
    path.bezierCurveTo(b[0]+(c[0]-a[0])/6,b[1]+(c[1]-a[1])/6,c[0]-(d[0]-b[0])/6,c[1]-(d[1]-b[1])/6,c[0],c[1]);}
  if(close)path.closePath();return path;
}
function poly(p){const h=new Path2D();p.forEach((q,i)=>i?h.lineTo(...q):h.moveTo(...q));h.closePath();return h}
function chain(x,y,ang,len,n,amp,f,ph){const o=[[x,y]];for(let i=1;i<=n;i++){const u=i/n,a=ang+amp*u*sin(T*f-i*.62+ph)+amp*.35*u*sin(T*f*1.7-i*.9+ph*2);x+=cos(a)*len/n;y+=sin(a)*len/n;o.push([x,y])}return o}
function ribbon(p,w){const L=[],R=[],n=p.length;for(let i=0;i<n;i++){const a=p[Math.max(0,i-1)],b=p[Math.min(n-1,i+1)],d=Math.hypot(b[0]-a[0],b[1]-a[1])||1,nx=-(b[1]-a[1])/d,ny=(b[0]-a[0])/d,h=w(i/(n-1))/2;L.push([p[i][0]+nx*h,p[i][1]+ny*h]);R.unshift([p[i][0]-nx*h,p[i][1]-ny*h])}return smooth(L.concat(R),true)}
function dots(c,step,r,col){const t=document.createElement('canvas'),k=step*D;t.width=t.height=Math.round(k);const q=t.getContext('2d'),s=t.width/step;q.scale(s,s);q.fillStyle=col;for(const[a,b]of[[0,0],[step,0],[0,step],[step,step],[step/2,step/2]]){q.beginPath();q.arc(a,b,r,0,TAU);q.fill()}const p=c.createPattern(t,'repeat');p.setTransform(new DOMMatrix().scale(1/s));return p}
function layer(name,draw){const c=document.createElement('canvas');c.width=cv.width;c.height=cv.height;const g=c.getContext('2d');g.scale(D,D);g.lineJoin='round';g.lineCap='round';draw(g);layers[name]=c}

// ---- the city, inked once per window size
const M=()=>({x:W-185*S,y:H*.40,r:Math.min(225*S,W*.42)});
function sky(g){
  g.fillStyle=INK;g.fillRect(0,0,W,H);
  const m=M(),st=9,r=rng(4);
  g.fillStyle=PAPER;
  for(let j=0,y=0;y<H;y+=st/2,j++){const u=clamp((y/H-.34)/.5,0,1),q=u*u*4.6;if(q>.35)for(let x=j%2*st/2;x<W;x+=st){g.beginPath();g.arc(x,y,q,0,TAU);g.fill()}}
  for(let i=0;i<W*H/11000;i++){const x=r()*W,y=r()*H*.46,s=.6+r()*1.5;g.beginPath();g.arc(x,y,s,0,TAU);g.fill();if(r()<.1){g.fillRect(x-7,y-.5,14,1);g.fillRect(x-.5,y-7,1,14)}}
  g.fillStyle=INK;g.beginPath();g.arc(m.x,m.y,m.r+16*S,0,TAU);g.fill();
  g.strokeStyle=PAPER;for(let i=0;i<110;i++){const a=i/110*TAU,l=(8+r()*46)*S;g.lineWidth=.6+r()*1.8;g.beginPath();g.moveTo(m.x+cos(a)*(m.r+18*S),m.y+sin(a)*(m.r+18*S));g.lineTo(m.x+cos(a)*(m.r+18*S+l),m.y+sin(a)*(m.r+18*S+l));g.stroke()}
  g.fillStyle=PAPER;g.beginPath();g.arc(m.x,m.y,m.r,0,TAU);g.fill();
  g.save();g.clip();g.fillStyle=dots(g,6.5,1.5,INK);
  for(const[a,b,c]of[[-.5,-.45,.2],[-.72,.05,.13],[.45,.5,.26],[-.35,.62,.17],[.6,-.35,.15],[-.18,-.75,.1]]){g.beginPath();g.ellipse(m.x+a*m.r,m.y+b*m.r,c*m.r,c*m.r*.86,.4,0,TAU);g.fill()}
  g.beginPath();g.arc(m.x,m.y,m.r+2,0,TAU);g.arc(m.x-m.r*.13,m.y-m.r*.1,m.r*.98,0,TAU,true);g.fill();g.restore();
}
function windows(g,x,y,w,h,cw,ch,r,p,col,live){for(let b=y+ch*.8;b<y+h-ch;b+=ch*1.7)for(let a=x+cw*.7;a<x+w-cw*1.2;a+=cw*1.75)if(r()<p){g.fillStyle=col;g.fillRect(a,b,cw,ch);if(live&&r()<.12)lit.push([a,b,cw,ch,r()*20])}}
function far(g){const r=rng(11),base=H-70*S;for(let x=-30;x<W+30;){const w=(34+r()*62)*S,h=(120+r()*170)*S,y=base-h;g.fillStyle=PAPER;g.fillRect(x,y,w,H-y);g.fillStyle=dots(g,5,1.75,INK);g.fillRect(x,y,w,H-y);g.strokeStyle=INK;g.lineWidth=1.6;g.strokeRect(x,y,w,H-y);if(r()<.4){g.beginPath();g.moveTo(x+w/2,y);g.lineTo(x+w/2,y-(20+r()*40)*S);g.stroke()}windows(g,x,y,w,h,5*S,7*S,r,.35,PAPER);x+=w+(r()<.3?10:-3)*S}}
function mid(g){const r=rng(29),base=H-50*S;for(let x=-40;x<W+30;){const w=(70+r()*90)*S,h=(70+r()*125)*S,y=base-h,white=r()<.34;
    g.fillStyle=white?PAPER:INK;g.strokeStyle=white?INK:PAPER;g.lineWidth=2.2;g.fillRect(x,y,w,H-y);g.strokeRect(x,y,w,H-y);
    if(white){g.lineWidth=.9;for(let k=0;k<h;k+=4.5){g.beginPath();g.moveTo(x+w*.72+r()*5,y+k+8);g.lineTo(x+w,y+k);g.stroke()}windows(g,x,y,w*.72,h,8*S,11*S,r,.85,INK)}
    else windows(g,x,y,w,h,8*S,11*S,r,.55,PAPER,true);
    if(r()<.5){g.fillStyle=white?PAPER:INK;g.lineWidth=2;const a=x+w*.2,b=22*S;g.fillRect(a,y-b,w*.35,b);g.strokeRect(a,y-b,w*.35,b)}
    if(r()<.45){g.lineWidth=2;g.beginPath();g.moveTo(x+w*.8,y);g.lineTo(x+w*.8,y-46*S);g.moveTo(x+w*.8-11*S,y-36*S);g.lineTo(x+w*.8+11*S,y-36*S);g.moveTo(x+w*.8-7*S,y-26*S);g.lineTo(x+w*.8+7*S,y-26*S);g.strokeStyle=PAPER;g.lineWidth=5;g.stroke();g.strokeStyle=INK;g.lineWidth=2;g.stroke()}
    x+=w+(r()<.35?14:0)*S}}
const LEDGE=()=>H-84*S;
function brick(g,x,y,w,h,r){g.fillStyle=PAPER;g.strokeStyle=INK;g.fillRect(x,y,w,h);g.lineWidth=1.1;for(let j=0,b=y;b<y+h;b+=11*S,j++)for(let a=x+(j%2)*13*S;a<x+w;a+=26*S)if(r()<.62){g.beginPath();g.moveTo(a+2,b+r());g.lineTo(Math.min(x+w,a+22*S),b+r()*1.5);if(r()<.5)g.lineTo(Math.min(x+w,a+22*S),b+9*S);g.stroke()}g.lineWidth=3;g.strokeRect(x,y,w,h)}
function roof(g){const r=rng(7);
  // floor
  g.fillStyle=PAPER;g.fillRect(0,H-34*S,W,40*S);g.strokeStyle=INK;g.lineWidth=3.5;g.beginPath();g.moveTo(0,H-34*S);g.lineTo(W,H-34*S);g.stroke();
  for(let i=0;i<W/9;i++){g.lineWidth=.7+r();const x=r()*W,y=H-(4+r()*26)*S;g.beginPath();g.moveTo(x,y);g.lineTo(x+(10+r()*46),y+r()*2);g.stroke()}
  // water tower
  const x=66*S,y=H-188*S;g.strokeStyle=INK;
  for(const a of[-27,0,27]){g.strokeStyle=PAPER;g.lineWidth=9*S;g.beginPath();g.moveTo(x+a*S,y+78*S);g.lineTo(x+a*1.35*S,H-34*S);g.stroke();g.strokeStyle=INK;g.lineWidth=4.5*S;g.stroke()}
  g.lineWidth=2.4*S;g.beginPath();g.moveTo(x-30*S,y+92*S);g.lineTo(x+34*S,H-44*S);g.moveTo(x+30*S,y+92*S);g.lineTo(x-34*S,H-44*S);g.stroke();
  g.fillStyle=PAPER;g.lineWidth=3;g.fillRect(x-38*S,y+18*S,76*S,62*S);
  for(let i=0;i<13;i++){const a=x-38*S+i*6*S;g.lineWidth=i>7?2.6:1.1;g.beginPath();g.moveTo(a,y+18*S);g.lineTo(a+r(),y+80*S);g.stroke()}
  g.fillStyle=dots(g,5,1.6,INK);g.fillRect(x+12*S,y+18*S,26*S,62*S);g.lineWidth=3;g.strokeRect(x-38*S,y+18*S,76*S,62*S);
  g.fillStyle=INK;for(const b of[32,62])g.fillRect(x-40*S,y+b*S,80*S,4*S);
  const c=poly([[x-46*S,y+20*S],[x,y-14*S],[x+46*S,y+20*S]]);g.lineWidth=7;g.strokeStyle=PAPER;g.stroke(c);g.fill(c);g.strokeStyle=INK;
  // AC box, the cat's seat
  const ax=150*S,ay=H-80*S;g.fillStyle=PAPER;g.lineWidth=3;g.fillRect(ax,ay,84*S,48*S);g.strokeRect(ax,ay,84*S,48*S);g.beginPath();g.arc(ax+26*S,ay+24*S,17*S,0,TAU);g.stroke();g.lineWidth=1.4;for(let i=0;i<7;i++){g.beginPath();g.moveTo(ax+52*S,ay+(9+i*5)*S);g.lineTo(ax+76*S,ay+(9+i*5)*S);g.stroke()}
  // the hero's parapet
  const px=W-338*S,py=LEDGE();brick(g,px+10*S,py+20*S,350*S,90*S,r);
  g.fillStyle=dots(g,5,1.7,INK);g.fillRect(px+10*S,py+20*S,350*S,13*S);
  g.fillStyle=PAPER;g.lineWidth=3.5;g.fillRect(px,py,360*S,20*S);g.strokeRect(px,py,360*S,20*S);
  for(let i=0;i<26;i++){g.lineWidth=.8+r();const a=px+r()*330*S,b=py+(4+r()*13)*S;g.beginPath();g.moveTo(a,b);g.lineTo(a+(6+r()*26)*S,b+r());g.stroke()}
}
function resize(){D=Math.min(devicePixelRatio||1,2);W=innerWidth;H=innerHeight;S=clamp(H/880,.62,1.3);cv.width=Math.round(W*D);cv.height=Math.round(H*D);lit=[];layer('sky',sky);layer('far',far);layer('mid',mid);layer('roof',roof);if(still&&W&&H)frame(4)}

// ---- moving things
const clouds=[[.02,.17,1.1],[.42,.3,.8],[.78,.52,1.25],[.6,.1,.6]].map(([x,y,s],i)=>({x,y,s,r:rng(i+90)}));
clouds.forEach(c=>{c.b=[];for(let i=0;i<9;i++)c.b.push([i*24-96,-(sin((i+.5)/9*Math.PI)*34+c.r()*14),20+c.r()*15])});
function cloud(c){const span=W+500,x=((c.x*span-T*9*c.s)%span+span)%span-250,y=c.y*H;X.save();X.translate(x,y);X.scale(c.s*S,c.s*S*.8);
  const p=new Path2D();c.b.forEach(([a,b,r])=>{p.moveTo(a+r,b);p.arc(a,b,r,0,TAU)});p.rect(-118,-22,236,24);
  X.lineWidth=5;X.strokeStyle=INK;X.stroke(p);X.fillStyle=PAPER;X.fill(p);X.save();X.clip(p);X.fillStyle=pat.lite;X.fillRect(-150,-17,300,40);X.strokeStyle=INK;X.lineWidth=1.6;c.b.forEach(([a,b,r],i)=>{if(i%2){X.beginPath();X.arc(a,b+7,r*.72,3.6,5.2);X.stroke()}});X.restore();X.restore()}
let pat={};
const streaks=Array.from({length:26},(_,i)=>{const r=rng(i+300);return{y:r(),l:80+r()*260,v:700+r()*900,o:r()*9,w:.8+r()*2}});
function wind(g){X.fillStyle=PAPER;for(const s of streaks){const span=W+900,x=span-((T+s.o)*s.v%span)-300,y=s.y*H*.86+sin(T*2+s.o)*5,l=s.l*g;X.beginPath();X.moveTo(x,y);X.quadraticCurveTo(x+l*.5,y-s.w-4,x+l,y);X.quadraticCurveTo(x+l*.5,y+s.w-4,x,y);X.fill()}}
const sheets=Array.from({length:9},(_,i)=>{const r=rng(i+700);return{y:.12+r()*.7,v:90+r()*150,o:r()*30,s:.6+r()*.8}});
function papers(){for(const s of sheets){const span=W+160,x=span-((T+s.o)*s.v%span)-80,y=s.y*H+sin(T*1.7+s.o)*34,a=T*2.2+s.o;X.save();X.translate(x,y);X.rotate(sin(a)*.9);X.scale(s.s*S,s.s*S*(.35+.65*Math.abs(cos(a*.8))));X.beginPath();X.moveTo(-13,-9);X.quadraticCurveTo(0,-14+6*sin(a),13,-9);X.lineTo(13,9);X.quadraticCurveTo(0,4+6*sin(a),-13,9);X.closePath();X.fillStyle=PAPER;X.fill();X.strokeStyle=INK;X.lineWidth=2;X.stroke();X.lineWidth=1;X.beginPath();for(const k of[-4,0,4]){X.moveTo(-8,k);X.lineTo(8,k)}X.stroke();X.restore()}}
function crows(){const p=T*46%(W+900);for(let i=0;i<6;i++){const x=W+120-p+i*38*S+(i%2)*14,y=H*.2+Math.abs(i-2)*17*S+sin(T+i)*6,f=sin(T*9+i*1.3)*9;X.save();X.translate(x,y);X.scale(S,S);const b=smooth([[-17,-f],[-7,-3-f*.3],[0,1],[7,-3-f*.3],[17,-f],[7,2],[0,6],[-7,2]],true);X.strokeStyle=PAPER;X.lineWidth=4;X.stroke(b);X.fillStyle=INK;X.fill(b);X.restore()}}
function train(){const cyc=T%19;const y=H-172*S;X.fillStyle=INK;X.fillRect(0,y+27*S,W,7*S);X.fillStyle=PAPER;X.fillRect(0,y+26*S,W,1.5);for(let x=40;x<W;x+=150*S){X.fillStyle=INK;X.fillRect(x,y+30*S,9*S,120*S)}
  if(cyc>8)return;const x0=W+40-cyc*(W+1100*S)/7;for(let i=0;i<6;i++){const x=x0+i*148*S;if(x>W||x<-150*S)continue;X.fillStyle=PAPER;X.strokeStyle=INK;X.lineWidth=2.6;X.beginPath();X.roundRect(x,y,142*S,27*S,5*S);X.fill();X.stroke();X.fillStyle=INK;for(let k=0;k<6;k++)X.fillRect(x+(9+k*22)*S,y+6*S,15*S,10*S);X.fillRect(x,y+20*S,142*S,2.4*S)}}
function cat(){const x=196*S,y=H-80*S;X.save();X.translate(x,y);X.scale(S,S);const t=chain(14,-5,-.5+sin(T*.9)*.5,46,7,.9,2.2,0),tail=ribbon(t,u=>8-3*u);
  const tw=sin(T*3.1)>.96?3:0,b=smooth([[-15,0],[-17,-14],[-11,-26],[-3,-30],[7,-24],[16,-10],[17,0]],true),h=poly([[-24,-34],[-25,-50+tw],[-17,-44],[-9,-44],[-2,-51],[0,-34],[-4,-26],[-12,-23],[-20,-26]]);
  X.strokeStyle=PAPER;X.lineWidth=6;X.lineJoin='round';for(const p of[tail,b,h])X.stroke(p);X.fillStyle=INK;for(const p of[tail,b,h])X.fill(p);
  X.fillStyle=PAPER;if(T%5.3>.16){X.beginPath();X.ellipse(-18,-36,2.6,3.4,0,0,TAU);X.ellipse(-7.5,-36,2.6,3.4,0,0,TAU);X.fill();X.fillStyle=INK;X.fillRect(-18.6,-38.5,1.4,5);X.fillRect(-8.2,-38.5,1.4,5)}else{X.fillRect(-21,-36,6,1.4);X.fillRect(-10,-36,6,1.4)}
  X.restore()}

// ---- the courier. Local units: feet at 0,0; about 440 tall; wind blows to the left.
function hero(gust,busy){
  const fit=clamp((LEDGE()-520)/(475*S),.3,1),k=S*Math.min(1,W/620+.15)*lerp(1,fit,stage),br=sin(T*1.6)*1.6;X.save();X.translate(W-168*S,LEDGE()+4*S);X.scale(k,k);X.lineJoin='round';X.lineCap='round';
  const out=[],add=(p,f,s,w=2.4)=>out.push([p,f,s,w]);
  const g=gust,A=Math.PI;
  // scarf tails
  const s1=chain(-14,-344+br,A+.10-.22*g,290,14,.42+.3*g,3.4,0),s2=chain(-12,-338+br,A-.16-.12*g,215,12,.5+.3*g,3.9,1.6);
  add(ribbon(s2,u=>15+13*u),RED,INK,2.6);add(ribbon(s1,u=>17+17*u),RED,INK,2.6);
  for(const[s,o]of[[s1,4],[s2,-3]])add(smooth(s.slice(1,-2).map(([x,y])=>[x,y+o])),null,INK,1.5);
  // long hair from the back of the head
  const hy=-404+br;
  for(let i=0;i<9;i++){const u=i/8;add(ribbon(chain(lerp(16,-14,u),hy+lerp(-36,14,u),A+lerp(.16,-.42,u)-.1*g,lerp(150,84,Math.abs(u-.35)*1.4),9,.3+.28*g,4.2,i*.75),v=>(15-4*u)*(1-v)**.8+.6),INK)}
  for(const i of[1,3,5]){const u=i/8;add(smooth(chain(lerp(10,-20,u),hy+lerp(-36,14,u),A+lerp(.16,-.42,u)-.1*g,82,7,.3+.28*g,4.2,i*.75).slice(1)),null,PAPER,1.7)}
  // coat tails: lining, then the cloth
  const top=chain(-24,-256,A-.50+.26*g,236,11,.34+.2*g,3,0),low=chain(26,-104,A-.10+.12*g,214,11,.3+.2*g,3,.9),low2=chain(38,-112,A-.02+.1*g,150,9,.34,3.3,2.2);
  const tip=(a,b,n)=>{const e=a.at(-1),f=b.at(-1),o=[];for(let i=1;i<n;i++){const u=i/n;o.push([lerp(e[0],f[0],u)+(i%2?-15:9),lerp(e[1],f[1],u)+sin(T*3+i)*4])}return o};
  add(poly([[34,-230],...low2,[-30,-140]]),pat.tone,INK,2.4);
  add((()=>{const p=smooth(top);const q=new Path2D(),e=[...top,...tip(top,low,5),...low.slice().reverse(),[34,-250]];e.forEach((v,i)=>i?q.lineTo(...v):q.moveTo(...v));q.closePath();return q})(),INK,INK,3);
  for(const u of[.2,.42,.62,.82]){const f=top.map((p,i)=>[lerp(p[0],low[i][0],u),lerp(p[1],low[i][1],u)+sin(T*3-i*.6+u*9)*3]).slice(3+Math.round(u*3)%3,11);add(ribbon(f,v=>3.4*sin(v*Math.PI)+.2),PAPER)}
  // legs and boots
  add(poly([[-24,-150],[-34,-60],[-42,-18],[-20,-16],[-10,-62],[4,-140]]),INK,INK);add(poly([[2,-150],[14,-62],[20,-16],[44,-18],[36,-64],[30,-150]]),INK,INK);
  for(const[x,d]of[[-32,-1],[33,1]]){add(smooth([[x-13,-44],[x+13,-44],[x+14,-16],[x+(d>0?27:15),-8],[x+(d>0?28:15),0],[x-(d<0?28:15),0],[x-(d<0?27:15),-8],[x-14,-16]],true),INK,INK);add(poly([[x-(d<0?29:16),-5],[x+(d>0?29:16),-5],[x+(d>0?29:16),2],[x-(d<0?29:16),2]]),PAPER,INK,2);add(smooth([[x-13,-42],[x,-38],[x+13,-42]]),null,PAPER,3);for(const y of[-30,-23,-16])add(smooth([[x-5,y],[x+6,y-3]]),null,PAPER,1.6)}
  for(const l of[[[-14,-128],[-22,-70],[-27,-48]],[[21,-128],[25,-80],[28,-48]]])add(smooth(l),null,PAPER,1.5);
  // coat body
  add(smooth([[-18,-344+br],[-46,-328+br],[-41,-288],[-30,-250],[-38,-180],[-45,-104],[-12,-96],[4,-130],[14,-96],[47,-106],[40,-180],[29,-250],[41,-288],[46,-328+br],[18,-344+br]],true),INK,INK,3);
  // open front: shirt, belt
  add(poly([[-11,-340+br],[12,-340+br],[10,-262],[-7,-262]]),PAPER,INK,2);add(smooth([[-3,-322+br],[-1,-296],[-4,-268]]),null,INK,1.4);
  add(poly([[-7,-250],[10,-250],[18,-100],[4,-132],[-13,-100]]),pat.tone,INK,2);
  add(poly([[-31,-262],[30,-262],[30,-249],[-31,-249]]),INK,PAPER,1.8);add(poly([[-7,-266],[10,-266],[10,-245],[-7,-245]]),PAPER,INK,2.4);
  add(smooth([[-15,-338+br],[-14,-290],[-10,-264]]),null,PAPER,2);add(smooth([[16,-338+br],[15,-290],[12,-264]]),null,PAPER,2);
  add(smooth([[-11,-246],[-18,-170],[-17,-104]]),null,PAPER,2);add(smooth([[13,-246],[22,-170],[21,-104]]),null,PAPER,2);
  // arms, hands in pockets
  for(const d of[-1,1]){add(smooth([[d*30,-338+br],[d*48,-330+br],[d*60,-292],[d*67,-258],[d*58,-232],[d*36,-212],[d*28,-226],[d*42,-254],[d*38,-290]],true),INK,PAPER,1.8);add(smooth([[d*53,-318+br],[d*60,-280],[d*60,-256]]),null,PAPER,2);add(smooth([[d*56,-262],[d*48,-256],[d*44,-250]]),null,PAPER,1.6);add(poly([[d*24,-224],[d*46,-216],[d*45,-208],[d*23,-215]]),INK,PAPER,1.8)}
  // courier strap and bag
  add(poly([[34,-334+br],[41,-329+br],[-28,-206],[-35,-212]]),PAPER,INK,2);
  add(poly([[-66,-214],[-20,-208],[-23,-166],[-69,-172]]),PAPER,INK,2.8);add(poly([[-67,-214],[-19,-208],[-28,-189],[-46,-184],[-63,-194]]),pat.lite,INK,2.2);
  add((()=>{const p=[];for(let i=0;i<10;i++){const a=i*TAU/10-1.45,r=i%2?2.6:6;p.push([-45+cos(a)*r,-192+sin(a)*r])}return poly(p)})(),INK);
  // collar and scarf wrap
  add(poly([[-17,-338+br],[-33,-352+br],[-28,-326+br],[-12,-312+br]]),INK,PAPER,1.8);add(poly([[17,-338+br],[34,-352+br],[30,-326+br],[13,-312+br]]),INK,PAPER,1.8);
  // head
  const look=busy?sin(T*.8)*2:sin(T*.35)*3;
  X.lineWidth=1;
  add(smooth([[-25,hy-16],[-26,hy+4],[-20,hy+20],[-7,hy+34],[4,hy+33],[18,hy+20],[25,hy+4],[25,hy-16],[0,hy-34]],true),PAPER,INK,2.4);
  const ex=-4+look*.5,blink=T%4.7<.13||(T%13<.13);
  for(const d of[-1,1]){const x=ex+d*11.5,w=d<0?7.2:8;
    if(blink)add(smooth([[x-w,hy+5],[x,hy+7.5],[x+w,hy+5]]),null,INK,2.6);
    else{add(smooth([[x-w,hy+1],[x,hy-4],[x+w,hy],[x+w-2,hy+8],[x,hy+10],[x-w+2,hy+8]],true),'#fff');add((()=>{const p=new Path2D();p.ellipse(x+look*.7-1,hy+3.4,4.3,5.6,0,0,TAU);return p})(),INK);add((()=>{const p=new Path2D();p.ellipse(x+look*.7-2.6,hy+.2,1.7,2.2,0,0,TAU);return p})(),'#fff');add(ribbon([[x-w-2*(d<0),hy+(d<0?.5:2.6)],[x-w*.4,hy-2.2],[x+w*.5,hy-2.4],[x+w+2.4*(d>0),hy+(d>0?.2:2.6)]],v=>2.6+2.2*sin(v*Math.PI)),INK);add(smooth([[x-w*.5,hy+10.6],[x+w*.5,hy+10.4]]),null,INK,1.1)}
    add(ribbon(d<0?[[x-8,hy-10],[x-1,hy-12],[x+6,hy-8.5]]:[[x-6,hy-8.5],[x+1,hy-12.5],[x+9,hy-11]],v=>1+2.4*(d<0?v:1-v)),INK)}
  add(smooth([[ex-1.5,hy+12],[ex-3.4,hy+16],[ex-1,hy+17]]),null,INK,1.3);
  for(const q of[15,18.5,22])add(smooth([[q,hy+12],[q-2.5,hy+17]]),null,INK,1);
  // scarf wrap over the chin
  add(smooth([[-27,-374+br],[-10,-367+br],[8,-368+br],[27,-377+br],[31,-354+br],[20,-338+br],[-2,-331+br],[-22,-337+br],[-32,-353+br]],true),RED,INK,2.8);
  add(smooth([[-28,-360+br],[-6,-350+br],[14,-352+br],[28,-364+br]]),null,INK,2);add(smooth([[-20,-344+br],[-4,-340+br],[12,-343+br]]),null,INK,1.5);add(smooth([[4,-364+br],[8,-354+br]]),null,INK,1.4);
  // hair in front
  const b=i=>sin(T*4.2+i*.9)*(1.6+2.4*g)-3*g;
  add(poly([[27,hy+10],[31,hy-12],[25,hy-31],[12,hy-43],[-3,hy-46],[-19,hy-40],[-30,hy-25],[-32,hy-6],[-31+b(0),hy+16],[-25,hy-5],[-23+b(1),hy+6],[-18,hy-13],[-14+b(2),hy+4],[-8,hy-15],[-4+b(3),hy-1],[2,hy-16],[4+b(4),hy+1],[11,hy-15],[14+b(5),hy-2],[19,hy-14],[22+b(6)*.6,hy+4],[23,hy-6]]),INK,INK,2);
  add(ribbon(chain(2,hy-44,A+.75,44,6,.5,4.6,0),v=>9*(1-v)+.5),INK);add(ribbon(chain(12,hy-42,A+.4,58,6,.5,4.3,2),v=>9*(1-v)+.5),INK);
  add(ribbon([[-24,hy-20],[-12,hy-29],[4,hy-31],[18,hy-24]],v=>5.5*sin(v*Math.PI)*(v*9%1>.25?1:.4)+.3),PAPER);
  // two passes: a white halo cuts the figure out of the night, then ink
  X.strokeStyle=PAPER;for(const[p,f,s,w]of out)if(f){X.lineWidth=w+7;X.stroke(p)}
  for(const[p,f,s,w]of out){if(f){if(typeof f!=='string'){X.fillStyle=PAPER;X.fill(p)}X.fillStyle=f;X.fill(p)}if(s){X.strokeStyle=s;X.lineWidth=w;X.stroke(p)}}
  X.restore()}

// ---- lettering that shouts
function shout(list,x,y,size,dx,dy,rot,fill=INK,edge=PAPER,amp=1){const f=Math.floor(T*7);list.forEach((n,i)=>{const r=rng(f*31+i*7),s=size/110*(1+.05*sin(T*5+i))*(1+i*.07);X.save();X.translate(x+dx*i+(r()-.5)*3*amp,y+dy*i+(r()-.5)*3*amp);X.rotate(rot+(r()-.5)*.03*amp);X.scale(s,s);X.translate(-45,-60);const p=sfxPaths[n][(f+i)%3];X.lineJoin='miter';X.strokeStyle=fill===INK?INK:INK;X.lineWidth=0;X.strokeStyle=edge;X.lineWidth=15;X.stroke(p);X.fillStyle=fill;X.fill(p);X.restore()})}
function focus(cx,cy,amt,col){const r=rng(Math.floor(T*12)),R=Math.hypot(W,H);X.fillStyle=col;for(let i=0;i<90;i++){const a=r()*TAU,w=.004+r()*.014*amt,q=(.30+r()*.22)*R/(.6+amt*.5);X.beginPath();X.moveTo(cx+cos(a)*q,cy+sin(a)*q);X.lineTo(cx+cos(a-w)*R,cy+sin(a-w)*R);X.lineTo(cx+cos(a+w)*R,cy+sin(a+w)*R);X.fill()}}

// ---- the beat: the page reacts to turns
let stage=0,stageT=0,busy=0,busyT=0,beat=null;
function hit(kind){beat={kind,at:T}}
function setBusy(v){v=v?1:0;if(v===busyT)return;busyT=v;hit(v?'start':'end')}
let last=0;
function frame(t){T=t;busy+=(busyT-busy)*.06;stage+=(stageT-stage)*.16;
  if(!pat.tone)pat={tone:dots(X,5.5,1.7,INK),lite:dots(X,6,1.15,INK)};
  const gust=clamp(.35+.35*sin(T*.7)+.25*sin(T*1.9+1)+.35*busy,0,1.15),sw=sin(T*.32);
  X.setTransform(D,0,0,D,0,0);const L=(n,x)=>X.drawImage(layers[n],x,0,W,H);
  X.fillStyle=INK;X.fillRect(0,0,W,H);L('sky',0);
  if(T%11<.7){const u=(T%11)/.7,x=W*(.75-.35*u),y=H*(.05+.17*u);X.strokeStyle=PAPER;X.lineWidth=2.4*(1-u)+.3;X.beginPath();X.moveTo(x,y);X.lineTo(x+110,y-54);X.stroke()}
  clouds.forEach(cloud);crows();
  X.save();X.translate(sw*3,0);X.scale(1.008,1);L('far',-4);X.restore();train();
  X.save();X.translate(sw*7,0);X.scale(1.016,1);L('mid',-9);for(const[a,b,w,h,o]of lit)if(sin(T*.5+o)>.45){X.fillStyle=INK;X.fillRect(a-9.5,b-.5,w+1,h+1)}X.restore();
  if(busy>.05)focus(W-168*S,H*.45,busy,PAPER);
  wind(.35+gust*.9);
  const z=68*S*(1+.09*gust);shout(['bi','yu','o','o','o'],W-285*S,96*S,z,60*S,13*S,-.12,INK,PAPER);
  papers();L('roof',0);cat();hero(gust,busy>.5);
  if(beat){const u=(T-beat.at)/1.7;if(u>1||u<0)beat=null;else{const pop=u<.09?2.4-u/.09*1.4:1,c=beat.kind==='start'?['do','n','ex']:['ba','bar','n','ex'];if(u<.14)focus(W*.5,H*.45,1.6,PAPER);X.globalAlpha=u>.85?(1-u)/.15:1;const n=c.length,sz=Math.min(230*S,W*.16);shout(c,W*.5-(n-1)*sz*.42,H*.52,sz*pop,sz*.88,-sz*.1,-.13,RED,PAPER,2.4);X.globalAlpha=1}}
}
const page=matchMedia('(prefers-color-scheme: dark)');stageT=stage=page.matches?1:0;page.addEventListener('change',()=>{stageT=page.matches?1:0;if(still){stage=stageT;frame(4)}});
addEventListener('resize',()=>{pat={};resize()});resize();
// The page can open before it has a size, without a resize event after.
setInterval(()=>{if(innerWidth!==W||innerHeight!==H){pat={};resize()}},250);
if(!still){(function loop(ms){requestAnimationFrame(loop);if(document.hidden||ms-last<1000/25)return;last=ms;frame(ms/1000+20)})(0)}
const y=window.ytimesy;
if(y){const mood=t=>{const v=t&&(t['--app-mood']??t.mood);if(v!=null)setBusy(+v)};try{y.on('theme',mood)}catch(e){}}
if(y&&!still){const on=(n,f)=>{try{const p=y.on(n,f);p&&p.catch&&p.catch(()=>{})}catch(e){}};on('turn.started',()=>setBusy(1));on('turn.finished',()=>setBusy(0));on('message.sent',()=>hit('start'))}
