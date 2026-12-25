import glob
n=0
for f in glob.glob('dist/client/assets/*.js'):
    s=open(f).read()
    a='function ma(e){throw ba('
    if a in s and 'a(418,' in s:
        s=s.replace(a,'''function ma(e){try{var up=[];for(var q=e;q&&up.length<40;q=q.return){var t=q.type,p=q.memoizedProps||q.pendingProps||{};up.push(typeof t==="string"?t+(p.id?"#"+p.id:"")+(typeof p.className==="string"?"."+p.className:""):(t&&(t.displayName||t.name))||"tag"+q.tag)}var w=M;setTimeout(function(m){throw new Error(m)},0,"[mismatch] wanted "+up.join(" < ")+" || text "+(typeof e.pendingProps==="string"?e.pendingProps:"")+" || server has "+(w?(w.outerHTML||w.nodeType+":"+w.data||"").slice(0,500)+" || in "+(w.parentNode&&w.parentNode.outerHTML||"").slice(0,1200):"nothing")+" || ready "+document.readyState+" || path "+location.href+" "+innerWidth+"x"+innerHeight)}catch(x){}throw ba(''',1)
        open(f,'w').write(s); n+=1
print('patched',n)
assert n==1
