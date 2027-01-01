import os,shutil,statistics as st,subprocess as s,sys,time
W='/tmp/pu'; shutil.rmtree(W,ignore_errors=True); os.makedirs(W)
s.run([sys.executable,'-m','venv',W+'/tools'],check=True)
s.run([W+'/tools/bin/pip','install','-q','-U','pip','uv'],check=True)
UV=W+'/tools/bin/uv'
print('START',s.getoutput(W+'/tools/bin/pip --version')[:12],s.getoutput(UV+' --version'),sys.version.split()[0])
SETS={'one small (requests)':['requests'],
 'web app (fastapi uvicorn sqlalchemy pydantic httpx pytest ruff)':'fastapi uvicorn sqlalchemy pydantic httpx pytest ruff'.split(),
 'data (pandas numpy scikit-learn matplotlib jupyter)':'pandas numpy scikit-learn matplotlib jupyter'.split()}
def t(c,**e):
    a=time.perf_counter(); s.run(c,check=True,stdout=s.DEVNULL,stderr=s.DEVNULL,env={**os.environ,**e}); return time.perf_counter()-a
for name,pk in SETS.items():
    r={k:[] for k in('pip cold','uv cold','pip warm','uv warm','pip nothing to do','uv nothing to do')}
    for i in range(3):
        for tool in(('pip','uv') if i%2==0 else ('uv','pip')):
            cache=f'{W}/cache-{tool}'; shutil.rmtree(cache,ignore_errors=True)
            for mode in('cold','warm','nothing to do'):
                v=f'{W}/v'
                if mode!='nothing to do':
                    shutil.rmtree(v,ignore_errors=True); s.run([sys.executable,'-m','venv',v],check=True)
                    s.run([v+'/bin/pip','install','-q','-U','pip'],check=True)
                c=[v+'/bin/pip','install',*pk] if tool=='pip' else [UV,'pip','install','--python',v+'/bin/python',*pk]
                r[f'{tool} {mode}'].append(t(c,PIP_CACHE_DIR=cache,UV_CACHE_DIR=cache))
    print(name,flush=True)
    for m in('cold','warm','nothing to do'):
        a,b=st.median(r['pip '+m]),st.median(r['uv '+m]); print(f'   {m:14} pip {a:7.2f}s  uv {b:7.2f}s  {a/b:5.1f}x  saves {a-b:.2f}s',flush=True)
