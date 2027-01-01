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
res={}
for i in range(4):
    for tool in(('pnpm','bun') if i%2==0 else ('bun','pnpm')):
        d=fresh(tool)
        if tool=='bun': shutil.copy(W+'/'+lock,d); open(d+'/package.json','w').write(pj)
        for p in('store','buncache'): 
            if i<4: shutil.rmtree(W+'/'+p,ignore_errors=True)
        for mode in('nothing downloaded','already downloaded','nothing to do'):
            if mode=='already downloaded': shutil.rmtree(d+'/node_modules')
            a=time.perf_counter(); r=sh(C[tool],d,**env); b=time.perf_counter()-a
            if r.returncode: print(tool,mode,'FAILED',r.stdout[-500:]); 
            res.setdefault((tool,mode),[]).append(b)
for m in('nothing downloaded','already downloaded','nothing to do'):
    a,b=res['pnpm',m],res['bun',m]; print(f"{m:20} pnpm {st.median(a):6.2f}s  bun {st.median(b):6.2f}s  {st.median(a)/st.median(b):.1f}x   all {[round(x,1) for x in a]} {[round(x,1) for x in b]}",flush=True)
for tool in C:
    print(tool,'node_modules MB',sh("du -sm node_modules | cut -f1",f'{W}/{tool}').stdout.strip())
    for c in('npx --no-install tsc --version','npx --no-install vitest run src/domain --maxWorkers=4 2>&1 | tail -12','YTIMESY_TARGET=cloudflare npm run -s build 2>&1 | tail -8'):
        a=time.perf_counter(); r=sh('set -o pipefail; '+c if 0 else c,f'{W}/{tool}',**env); print('--',tool,c[:60],'%.0fs'%(time.perf_counter()-a)); print(r.stdout[-900:],flush=True)
