# Our own project: pnpm against bun, then whether what bun installed really works.
import os,shutil,statistics as st,subprocess as s,time
W='/tmp/bp'; shutil.rmtree(W,ignore_errors=True); os.makedirs(W); SRC=os.getcwd()
def sh(c,d,**e): return s.run(c,shell=True,cwd=d,env={**os.environ,'CI':'1',**e},stdout=s.PIPE,stderr=s.STDOUT,text=True)
print('START pnpm',sh('pnpm -v',W).stdout.strip(),'bun',sh('bun -v',W).stdout.strip(),'cores',os.cpu_count())
env=dict(npm_config_store_dir=W+'/store',BUN_INSTALL_CACHE_DIR=W+'/buncache')
def fresh(n):
    d=f'{W}/{n}'; shutil.rmtree(d,ignore_errors=True); sh(f'git clone -q --local --no-hardlinks {SRC} {d}',W); return d
d=fresh('bun'); r=sh('bun install',d,**env); print('bun reads pnpm-lock: exit',r.returncode,r.stdout[-400:]); 
lock=next((f for f in('bun.lock','bun.lockb') if os.path.exists(d+'/'+f)),None); print('lockfile',lock)
if not lock: raise SystemExit
shutil.copy(d+'/'+lock,W+'/'+lock); pj=open(d+'/package.json').read()
C={'pnpm':'pnpm install --frozen-lockfile','bun':'bun install --frozen-lockfile'}
print('migrated:',[l for l in r.stdout.splitlines() if 'igrat' in l][:3]); print('blocked:',sh('bun pm untrusted',d,**env).stdout[-700:])
def versions(d):
    import glob,json
    out={}
    for p in glob.glob(d+'/node_modules/*/package.json')+glob.glob(d+'/node_modules/@*/*/package.json'):
        try: j=json.load(open(p)); out[j['name']]=j['version']
        except Exception: pass
    return out
for tool in C:
    e=fresh(tool)
    if tool=='bun': shutil.copy(W+'/'+lock,e); open(e+'/package.json','w').write(pj)
    print(tool,'install exit',sh(C[tool],e,**env).returncode)
a,b=versions(W+'/pnpm'),versions(W+'/bun'); df=sorted((k,a[k],b.get(k)) for k in a if a[k]!=b.get(k)); print('top-level packages',len(a),'different with bun',len(df),df[:30])
for tool in C:
    for c in('YTIMESY_TARGET=cloudflare npm run -s build 2>&1 | tail -2','grep -n typecheck package.json; npm run -s typecheck 2>&1 | tail -12; echo exit ${PIPESTATUS[0]}'):
        t0=time.perf_counter(); q=s.run(['bash','-c',c],cwd=f'{W}/{tool}',env={**os.environ,'CI':'1',**env},stdout=s.PIPE,stderr=s.STDOUT,text=True); print('--',tool,c[:40],'%.0fs'%(time.perf_counter()-t0)); print(q.stdout[-1500:],flush=True)
