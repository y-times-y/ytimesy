"""How each model changed files in your own Claude Code history: python3 count_history.py [end, ISO UTC].

Reads ~/.claude/projects on this computer, sends nothing, and prints counts only.
"""
import glob,json,os,re,sys
from collections import Counter,defaultdict
from concurrent.futures import ProcessPoolExecutor
END=sys.argv[1] if len(sys.argv)>1 else "2026-12-25T08:00"
START=r"(?:^|[;&|(\n{]|\bdo|\bthen|\belse|\bxargs(?: -\S+)*)\s*(?:nice(?: -n \d+)? )?"
SED=re.compile(START+r"sed\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*i",re.M)
PERL=re.compile(START+r"perl\s+(?:-\S+\s+)*-[a-z0-9]*i",re.M)
PATCH=re.compile(START+r"(?:git (?:-C \S+ )?apply\b(?! --(?:stat|check))|patch -p)",re.M)
PYRUN=re.compile(START+r"(?:\S*/)?(?:python3?|uv run python)\b",re.M)
NODERUN=re.compile(START+r"(?:\S*/)?node\b",re.M)
PYW=re.compile(r"open\([^)\n]*,\s*(?:mode=)?['\"][wa]b?['\"]|write_text\(|write_bytes\(|['\"]r\+['\"]")
CHANGE=re.compile(r"\.replace\(|re\.subn?\(|\[:\w+\]\s*\+|\.index\(|\.insert\(|splitlines\(|readlines\(")
NEW=re.compile(r"\bcat\s*(?:<<-?\s*\S+\s*)?>\s*[^&\s]|\btee\s+[^-|\s]")
def kinds(x):
    k=set()
    # what the shell itself runs: heredoc bodies hold other programs' text
    shell=re.sub(r"<<-?\s*(['\"]?)(\w+)\1([^\n]*)\n.*?\n\s*\2\b",r"<<\2\3",x,flags=re.S)
    if SED.search(shell): k.add("sed")
    if PERL.search(shell): k.add("perl")
    if PATCH.search(shell): k.add("patch")
    if PYRUN.search(shell) and PYW.search(x) and CHANGE.search(x): k.add("python")
    if NODERUN.search(shell) and "writeFileSync" in x and re.search(r"\.replace\(|\.slice\(",x): k.add("node")
    return k,bool(NEW.search(shell))
def one(p):
    out=[]
    for l in open(p,errors="replace"):
        if '"tool_use' not in l: continue
        try: r=json.loads(l)
        except ValueError: continue
        m=r.get("message") or {}
        if not isinstance(m.get("content"),list): continue
        for b in m["content"]:
            if not isinstance(b,dict) or b.get("type")!="tool_use" or b.get("name") not in("Read","Write","Edit","MultiEdit","Bash"): continue
            i=b.get("input") or {}; n=b["name"]; x=""
            if n=="Bash":
                x=str(i.get("command","")); k,new=kinds(x)
                n="+".join(sorted(k)) if k else "bash new file" if new else "bash other"
                n=("E:"+n) if k else n
            elif n=="Read" and re.search(r"\.(png|jpe?g|gif|webp|pdf)$",str(i.get("file_path","")).lower()): n="Read image/pdf"
            out.append((b["id"],m.get("model"),r.get("timestamp") or "",n,x if n.startswith("E:") else ""))
    return out
if __name__=="__main__":
    fs=glob.glob(os.path.expanduser("~/.claude/projects/**/*.jsonl"),recursive=True); d={}
    with ProcessPoolExecutor(5) as ex:
        for o in ex.map(one,fs,chunksize=20):
            for t in o: d.setdefault(t[0],t[1:])
    c=defaultdict(Counter); first={}
    for m,t,n,x in d.values():
        if not t or t>=END: continue
        c[m][n]+=1; first[m]=min(first.get(m,t),t)
    print("end",END)
    for m,v in sorted(c.items(),key=lambda a:-sum(a[1].values())):
        e=sum(n for k,n in v.items() if k.startswith("E:"))
        if e<50: continue
        print(f"\n{m} since {first[m][:10]}: bash edits {e}, Edit {v['Edit']+v['MultiEdit']}, Write {v['Write']}, Read text {v['Read']}, image/pdf {v['Read image/pdf']}, bash new file only {v['bash new file']}, other bash {v['bash other']}")
        print("  ",{k[2:]:f"{n} ({n/e:.1%})" for k,n in v.most_common() if k.startswith("E:")})
