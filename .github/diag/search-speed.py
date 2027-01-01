import subprocess as sp,os,re,time,statistics as st,random
B={'rg16':'/opt/s/rg16','bgrep':'/opt/s/bgrep'}; Y=os.getcwd(); L='/opt/s/linux'
def sh(c,cwd): return sp.run(c,shell=True,cwd=cwd,stdin=sp.DEVNULL,capture_output=True,text=True)
for name,cwd,a in [('our repo: word',Y,"-n parseHeader ."),('our repo: list names only',Y,"--files ."),('linux: word',L,"-n PM_RESUME ."),('50 MB log: regex','/opt/s',"-n 'user_id=[0-9]+7 status=5[0-9][0-9]' log50.txt")]:
    for b,p in B.items():
        sh(f'{p} {a}',cwd)
        x=sh(f'strace -f -c -o /tmp/s {p} {a} >/dev/null; sort -k4 -n -r /tmp/s | head -60',cwd).stdout
        rows=[]
        for l in x.split('\n'):
            m=re.match(r'\s*([\d.]+)\s+([\d.]+)\s+(\d+)\s+(\d+)\s+(?:(\d+)\s+)?(\w+)$',l)
            if m and m[6]!='total': rows.append((int(m[4]),m[6]))
        rows.sort(reverse=True)
        t=sh(f"perf stat -r 10 -e task-clock,context-switches,page-faults,cpu-migrations {p} {a} 2>&1 >/dev/null | grep -E 'task-clock|context|faults|elapsed|user|sys'",cwd).stdout
        u=sh(f"for i in $(seq 20); do /usr/bin/time -f '%e %U %S %M' {p} {a} 2>&1 >/dev/null; done",cwd).stdout.split('\n')
        v=[list(map(float,l.split())) for l in u if re.match(r'^[\d. ]+$',l) and len(l.split())==4]
        print(f'\n### {name} | {b}: {sum(r[0] for r in rows)} system calls'); print('  ',', '.join(f'{n} {c}' for c,n in rows[:12]))
        print('   user s, system s, memory KB (medians):',[st.median(c) for c in zip(*v)][1:]); print(t)
    print('--- threads'); 
    for j in (1,2,4,8):
        T={b:[] for b in B}
        for i in range(25 if cwd!=L else 8):
            for b in random.sample(list(B),2):
                t=time.perf_counter(); sh(f'{B[b]} -j{j} {a}',cwd); T[b].append((time.perf_counter()-t)*1000)
        print(f'  -j{j}',{b:round(st.median(T[b]),1) for b in B})
print(sh("nproc; /opt/s/rg16 --version; strace -f -e trace=clone3,clone -o /tmp/c /opt/s/bgrep -n parseHeader . >/dev/null; grep -c clone /tmp/c; strace -f -e trace=clone3,clone -o /tmp/c /opt/s/rg16 -n parseHeader . >/dev/null; grep -c clone /tmp/c; strace -f /opt/s/bgrep -n parseHeader src/domain 2>&1 >/dev/null | grep -A14 'openat.*analytics.ts\"' | head -16; echo =====; strace -f /opt/s/rg16 -n parseHeader src/domain 2>&1 >/dev/null | grep -A14 'openat.*analytics.ts\"' | head -16",Y).stdout)
