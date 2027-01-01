import subprocess as sp,os,re,time,statistics as st,random
Y=os.getcwd(); L='/opt/s/linux'; S='/opt/s/'
B={'rg16 musl':(S+'rg16',0),'rg16 gnu':(S+'rg16gnu',0),'built, off':(S+'rgmine',0),'built, ON':(S+'rgmine',1),'bgrep':(S+'bgrep',0)}
def run(b,cwd,a):
    p,on=B[b]; e={**os.environ}; 
    if on: e['RG_SINGLE_READ']='1'
    t=time.perf_counter(); r=sp.run([p]+a,cwd=cwd,env=e,stdin=sp.DEVNULL,stdout=sp.PIPE,stderr=sp.PIPE); return (time.perf_counter()-t)*1000,r
random.seed(3); print('START'); print(f"{'':30}"+''.join(f'{b:>12}' for b in B)+'   ON vs off   same lines')
for n,cwd,a,k in [('repo: word',Y,['-n','parseHeader','.'],60),('repo: common word',Y,['-n','useState','.'],60),('repo: list matches',Y,['-l','export function','.'],60),('repo: regex',Y,['-n',r'function \w+Token\(','.'],60),('repo: ignore case',Y,['-n','-i','unauthorized','.'],60),('repo: word, 1 thread',Y,['-j1','-n','parseHeader','.'],30),
 ('linux: word',L,['-n','PM_RESUME','.'],15),('linux: regex',L,['-n','[A-Z]+_RESUME','.'],15),('linux: count',L,['-c','mutex_lock','.'],15),('linux: no fixed text',L,['-n',r'\w{5}\s+\w{5}\s+\w{5}\s+\w{5}\s+\w{5}','.'],6),('linux: word, 1 thread',L,['-j1','-n','PM_RESUME','.'],8),('1 big file: regex','/opt/s',['-n','user_id=[0-9]+7 status=5[0-9][0-9]','log50.txt'],20)]:
    T={b:[] for b in B}; O={b:sorted(run(b,cwd,a)[1].stdout.split(b'\n')) for b in B}
    for i in range(k):
        o=list(B); random.shuffle(o)
        for b in o: T[b].append(run(b,cwd,a)[0])
    m={b:st.median(T[b]) for b in B}
    print(f'{n:30}'+''.join(f'{m[b]:12.1f}' for b in B)+f"   {m['built, off']/m['built, ON']:.2f}x   {all(O[b]==O['rg16 gnu'] for b in B)} {len(O['rg16 gnu'])-1}",flush=True)
for b,(p,on) in B.items():
    sp.run(f"{'RG_SINGLE_READ=1 ' if on else ''}strace -f -c -o /tmp/s {p} -n parseHeader . >/dev/null",shell=True,cwd=Y,stdin=sp.DEVNULL)
    c={m[2]:int(m[1]) for l in open('/tmp/s') if (m:=re.match(r'\s*[\d.]+\s+[\d.]+\s+\d+\s+(\d+)\s+(?:\d+\s+)?(\w+)$',l)) and m[2]!='total'}
    print(b,'system calls',sum(c.values()),{k:c.get(k,0) for k in('open','openat','read','fcntl','close','statx','fstat')})
