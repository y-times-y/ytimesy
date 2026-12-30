import { posixShellQuoted as quote } from "#/domain/posix-command";
import type { GitTransferHost } from "../github/git-broker";

/**
 * Folders rebuilt from the repository (dependencies, build caches,
 * virtualenvs). Untracked files in them that no .gitignore covers are left out
 * of the export; tracked files and all other untracked files are kept. Same
 * list as the EC2 host's work-in-progress save (REGENERABLE_FOLDERS in
 * infra/workspace-host/workspace-common.mjs). dist, build, out, target and vendor
 * are deliberately not here: they can hold hand-written files.
 */
export const REGENERABLE_FOLDERS = [
	"node_modules",
	".next",
	".nuxt",
	".svelte-kit",
	".turbo",
	".parcel-cache",
	".cache",
	"__pycache__",
	".venv",
	"venv",
	".pytest_cache",
	".mypy_cache",
	".tox",
	".gradle",
	".pnpm-store",
	".npm",
] as const;

export type CheckpointExportOptions = {
	/**
	 * Each repository path's branch on GitHub. The work is also saved as only
	 * what the chat added to it, so a repository of any size has a copy.
	 */
	readonly baseBranches?: Readonly<Record<string, string>>;
	/** The machine's home folder: what the chat left there is noted, not saved. */
	readonly home?: string;
};

/**
 * Notes the files a copy does not hold (ignored ones such as .env, and
 * files in the home folder), by hash only, so a restore can tell whether the
 * new machine has the same ones. None: too many to tell.
 */
const LEFT_OUT_SCRIPT = `
def left_out(base,names):
 found={};total=0
 for name in names:
  top=base/name
  walk=[(str(top.parent),[],[top.name])] if top.is_symlink() or not top.is_dir() else os.walk(top)
  for folder,dirs,files in walk:
   dirs[:]=[d for d in dirs if d not in regen and d!='.git']
   for item in files:
    file=pathlib.Path(folder)/item
    key=str(file.relative_to(base))
    if file.is_symlink(): found[key]='link:'+os.readlink(file);continue
    if not file.is_file(): continue
    total+=file.stat().st_size
    if len(found)>=2000 or total>100000000: return None
    found[key]=hashlib.sha256(file.read_bytes()).hexdigest()
 return found
def ignored(path):
 # A subagent's own checkout beside this one is in no copy.
 if subprocess.check_output(['git','-C',str(path),'worktree','list','--porcelain']).decode().count('worktree ')>1: return None
 names=subprocess.check_output(['git','-C',str(path),'ls-files','--others','--ignored','--exclude-standard','--directory','-z']).decode().split('\\0')
 return left_out(pathlib.Path(path),[n.rstrip('/') for n in names if n and not regen.intersection(n.rstrip('/').split('/'))])
def outside(home,paths):
 base=pathlib.Path(home)
 kept={pathlib.Path(p).name for p in paths if pathlib.Path(p).parent==base}
 found=left_out(base,[e.name for e in base.iterdir() if not e.name.startswith('.') and e.name not in kept and e.name not in regen])
 packages=pathlib.Path('/var/lib/dpkg/status')
 if found is not None and packages.is_file(): found['/var/lib/dpkg/status']=hashlib.sha256(packages.read_bytes()).hexdigest()
 return found
`;

/** Export only Git work and per-chat native state, never auth files or dependencies. */
function exportCheckpointScript(
	repositories: readonly string[],
	nativeRoot: string | null,
	output: string,
	options: CheckpointExportOptions,
) {
	return `python3 -c ${quote(`import pathlib,subprocess,json,base64,sqlite3,tempfile,os,hashlib
regen=set(json.loads(${JSON.stringify(JSON.stringify(REGENERABLE_FOLDERS))}))
repos=json.loads(${JSON.stringify(JSON.stringify(repositories))})
bases=json.loads(${JSON.stringify(JSON.stringify(options.baseBranches ?? {}))})
home=${options.home ? JSON.stringify(options.home) : "None"}
root=${nativeRoot === null ? "None" : JSON.stringify(nativeRoot)}
def git(path,*args):
 return subprocess.check_output(['git','-C',path,*args])
def enc(data): return base64.b64encode(data).decode()
def too_large():
 print('checkpoint-too-large',flush=True)
 raise SystemExit(3)
${LEFT_OUT_SCRIPT}
# Only what the chat added to its GitHub branch: a machine made from the
# project already has the rest. Refs are listed because a bundle leaves out
# those that point at a commit GitHub has.
def additions(path,temp):
 if not on_github(path): return None
 tip='refs/remotes/origin/'+bases[path]
 refs=dict(reversed(line.split(' ',1)) for line in git(path,'for-each-ref','--format=%(objectname) %(refname)','refs/heads','refs/ytimesy').decode().splitlines())
 bundle=''
 if git(path,'rev-list','-n','1','HEAD',*refs,'--not',tip).strip():
  git(path,'bundle','create',temp+'/added.bundle','HEAD',*refs,'^'+tip)
  if os.path.getsize(temp+'/added.bundle')*4//3>20000000: too_large()
  bundle=enc(pathlib.Path(temp+'/added.bundle').read_bytes())
 return {'head':git(path,'rev-parse','HEAD').decode().strip(),'refs':refs,'bundle':bundle}
result={'repositories':[],'native':{}}
# The payload is base64 (4/3) of every repository's packed history: one
# over the limit is never bundled whole (that took minutes, on every try).
def packed(path):
 stats=dict(line.split(': ',1) for line in git(path,'count-objects','-v').decode().splitlines() if ': ' in line)
 return (int(stats.get('size-pack','0'))+int(stats.get('size','0')))*1024
# With the additions saved, a whole copy is only a spare: kept while small.
def on_github(path): return bases.get(path) and subprocess.run(['git','-C',path,'rev-parse','-q','--verify','refs/remotes/origin/'+bases[path]+'^{commit}'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0
whole=sum(packed(path) for path in repos)*4//3<=(4000000 if all(on_github(path) for path in repos) else 20000000)
for path in repos:
 with tempfile.TemporaryDirectory() as temp:
  bundle=temp+'/repo.bundle'
  added=additions(path,temp)
  if added is None and not whole: too_large()
  if whole: git(path,'bundle','create',bundle,'HEAD','--all')
  files={}
  for name in git(path,'ls-files','--others','--exclude-standard','-z').decode().split('\\0'):
   if not name: continue
   if regen.intersection(name.split('/')[:-1]): continue
   file=pathlib.Path(path)/name
   if file.is_symlink(): raise RuntimeError('Untracked symlink must be tracked before checkpointing')
   files[name]=enc(file.read_bytes())
  branch=git(path,'symbolic-ref','--short','HEAD').decode().strip()
  shallow=pathlib.Path(git(path,'rev-parse','--git-path','shallow').decode().strip())
  if not shallow.is_absolute(): shallow=pathlib.Path(path)/shallow
  result['repositories'].append({'path':path,'branch':branch,'bundle':enc(pathlib.Path(bundle).read_bytes()) if whole else '','added':added,'ignored':ignored(path),'shallow':shallow.read_text() if shallow.exists() else '', 'work':enc(git(path,'diff','--binary','HEAD')),'index':enc(git(path,'diff','--cached','--binary','HEAD')),'files':files})
if root:
 native=pathlib.Path(root)
 for folder in ['home/.codex/sessions','home/.codex/archived_sessions']:
  for file in (native/folder).rglob('*.jsonl'):
   if file.is_symlink(): raise RuntimeError('Invalid native history')
   result['native'][str(file.relative_to(native))]=enc(file.read_bytes())
 for file in (native/'home/.codex').glob('state_*.sqlite'):
  if file.is_symlink(): raise RuntimeError('Invalid native state')
  with tempfile.TemporaryDirectory() as temp:
   destination=sqlite3.connect(temp+'/state.sqlite')
   source=sqlite3.connect('file:'+str(file)+'?mode=ro',uri=True)
   source.backup(destination);destination.close();source.close()
   result['native'][str(file.relative_to(native))]=enc(pathlib.Path(temp+'/state.sqlite').read_bytes())
 for name in ['ytimesy-codex-thread-state.json']:
  file=native/name
  if file.exists(): result['native'][name]=enc(file.read_bytes())
if home: result['outside']=outside(home,repos)
payload=json.dumps(result)
if len(payload)>20000000 and all(repo['added'] for repo in result['repositories']):
 for repo in result['repositories']: repo['bundle']=''
 payload=json.dumps(result)
if len(payload)>20000000: too_large()
pathlib.Path(${JSON.stringify(output)}).write_text(payload)
os.chmod(${JSON.stringify(output)},0o600)`)} `;
}

/** The chat's work is over the checkpoint's size limit. */
export class CheckpointTooLarge extends Error {
	constructor() {
		super("The workspace is too large to checkpoint.");
		this.name = "CheckpointTooLarge";
	}
}

export async function exportGuestCheckpoint(
	host: GitTransferHost,
	repositories: readonly string[],
	nativeRoot: string | null,
	output: string,
	options: CheckpointExportOptions = {},
) {
	if (!host.readTextFile)
		throw new Error("Checkpoint file transfer unavailable.");
	try {
		const result = await host.exec(
			exportCheckpointScript(repositories, nativeRoot, output, options),
			120_000,
		);
		if (result.exitCode === 3 && result.stdout.includes("checkpoint-too-large"))
			throw new CheckpointTooLarge();
		if (result.exitCode !== 0)
			throw new Error(
				`Could not capture checkpoint; the previous checkpoint remains available. ${(result.stderr ?? "").trim().split("\n").slice(-1)[0]?.slice(0, 200) ?? ""}`.trim(),
			);
		const text = await host.readTextFile(output);
		if (!text) throw new Error("Checkpoint capture returned no data.");
		return text;
	} finally {
		await host.exec(`rm -f ${quote(output)}`, 10_000).catch(() => undefined);
	}
}

/** The new machine's checkout lacks the GitHub commit the work starts from. */
export class CheckpointBaseMissing extends Error {
	constructor() {
		super("The new machine's checkout is older than the saved work.");
		this.name = "CheckpointBaseMissing";
	}
}

/**
 * Puts the saved work on a new machine. In the checkout the machine came
 * with when it can (its installed dependencies stay), else in a checkout
 * rebuilt from the copy. `complete` is true only when the files the copy
 * leaves out are also the same there: nothing of the chat's is missing.
 */
export async function restoreGuestCheckpoint(
	host: GitTransferHost,
	payload: string,
	paths: readonly string[],
	nativeRoot: string | null,
	transfer: string,
	options: { readonly home?: string } = {},
): Promise<{ complete: boolean }> {
	await host.writeTextFile(transfer, payload);
	const script = `import pathlib,json,base64,subprocess,os,tempfile,shutil,re,hashlib
regen=set(json.loads(${JSON.stringify(JSON.stringify(REGENERABLE_FOLDERS))}))
home=${options.home ? JSON.stringify(options.home) : "None"}
data=json.loads(pathlib.Path(${JSON.stringify(transfer)}).read_text())
allowed=json.loads(${JSON.stringify(JSON.stringify(paths))})
root=${nativeRoot === null ? "None" : JSON.stringify(nativeRoot)}
def safe_parents(file,base):
 if file.is_symlink(): raise RuntimeError('Symlink at restore destination')
 current=base
 if current.is_symlink(): raise RuntimeError('Symlink in restore root')
 for part in file.relative_to(base).parts[:-1]:
  current=current/part
  if current.is_symlink(): raise RuntimeError('Symlink in restore path')
def dec(text): return base64.b64decode(text,validate=True)
${LEFT_OUT_SCRIPT}
def has(path,commit): return subprocess.run(['git','-C',str(path),'cat-file','-e',commit+'^{commit}'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0
def git(path,*args,input=None): return subprocess.run(['git','-C',str(path),'-c','core.hooksPath=/dev/null',*args],input=input,check=True,stdout=subprocess.DEVNULL)
for repo in data['repositories']:
 if repo['path'] not in allowed: raise RuntimeError('Unexpected repository path')
 for name in repo['files']:
  p=pathlib.PurePosixPath(name)
  if p.is_absolute() or '..' in p.parts or '.git' in p.parts: raise RuntimeError('Invalid untracked path')
 for field in ['bundle','work','index']: dec(repo[field])
 if any(not re.fullmatch('[0-9a-f]{40}|[0-9a-f]{64}',line) for line in repo.get('shallow','').splitlines()): raise RuntimeError('Invalid shallow boundary')
 subprocess.run(['git','check-ref-format','--branch',repo['branch']],check=True,stdout=subprocess.DEVNULL)
 added=repo.get('added')
 if added:
  dec(added['bundle'])
  for name,commit in [('refs/heads/'+repo['branch'],added['head']),*added['refs'].items()]:
   if not re.fullmatch('[0-9a-f]{40}|[0-9a-f]{64}',commit) or not name.startswith(('refs/heads/','refs/ytimesy/')): raise RuntimeError('Invalid saved ref')
   subprocess.run(['git','check-ref-format',name],check=True,stdout=subprocess.DEVNULL)
if data['native'] and not root: raise RuntimeError('Unexpected native history')
for name in data['native']:
 p=pathlib.PurePosixPath(name)
 valid=name=='ytimesy-codex-thread-state.json' or (name.startswith(('home/.codex/sessions/','home/.codex/archived_sessions/')) and name.endswith('.jsonl')) or (p.parent==pathlib.PurePosixPath('home/.codex') and p.name.startswith('state_') and p.name.endswith('.sqlite'))
 if p.is_absolute() or '..' in p.parts or not valid: raise RuntimeError('Invalid native history path')
 dec(data['native'][name])
# Adds the chat's commits to the machine's own checkout. False: it lacks the
# commit they start from (nothing was changed).
def receive(repo):
 added=repo.get('added');target=pathlib.Path(repo['path'])
 if not added or target.is_symlink() or not (target/'.git').is_dir(): return False
 if added['bundle']:
  with tempfile.TemporaryDirectory() as tmp:
   bundle=pathlib.Path(tmp)/'added.bundle';bundle.write_bytes(dec(added['bundle']))
   if subprocess.run(['git','-C',str(target),'bundle','unbundle',str(bundle)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode: return False
 return all(has(target,commit) for commit in [added['head'],*added['refs'].values()])
def complete():
 for repo in data['repositories']:
  if repo.get('ignored') is None or ignored(repo['path'])!=repo['ignored']: return False
 return home is not None and data.get('outside') is not None and outside(home,allowed)==data['outside']
received=[receive(repo) for repo in data['repositories']]
if any(not ok and not repo['bundle'] for ok,repo in zip(received,data['repositories'])):
 print('checkpoint-base-missing',flush=True)
 raise SystemExit(4)
for ok,repo in zip(received,data['repositories']):
 target=pathlib.Path(repo['path'])
 if ok:
  git(target,'checkout','-f','--detach',repo['added']['head'])
  for name,commit in repo['added']['refs'].items(): git(target,'update-ref',name,commit)
  git(target,'checkout','-f','-B',repo['branch'],repo['added']['head'])
  git(target,'clean','-fdq',*[part for folder in regen for part in ('-e',folder)])
  if repo['work']: git(target,'apply','--binary',input=dec(repo['work']))
  if repo['index']: git(target,'apply','--cached','--binary',input=dec(repo['index']))
  for name,content in repo['files'].items():
   dest=target/name
   safe_parents(dest,target)
   dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(dec(content))
  continue
 with tempfile.TemporaryDirectory(dir=str(target.parent),prefix='.ytimesy-restore-') as tmp:
  stage=pathlib.Path(tmp)/'checkout';stage.mkdir()
  bundle=pathlib.Path(tmp)/'repo.bundle';bundle.write_bytes(dec(repo['bundle']))
  git(stage,'init')
  if repo.get('shallow'): (stage/'.git/shallow').write_text(repo['shallow'])
  git(stage,'bundle','verify',str(bundle));git(stage,'fetch',str(bundle),'HEAD');git(stage,'checkout','-b',repo['branch'],'FETCH_HEAD')
  if any(line.split(' ',1)[-1].startswith('refs/ytimesy/') for line in subprocess.check_output(['git','bundle','list-heads',str(bundle)],text=True).splitlines()):
   git(stage,'fetch',str(bundle),'refs/ytimesy/*:refs/ytimesy/*')
  if repo['work']: git(stage,'apply','--binary',input=dec(repo['work']))
  if repo['index']: git(stage,'apply','--cached','--binary',input=dec(repo['index']))
  for name,content in repo['files'].items():
   dest=stage/name
   safe_parents(dest,stage)
   dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(dec(content))
  if target.exists():
   original=pathlib.Path(tmp)/'template';target.rename(original)
  stage.rename(target)
if root:
 for name,content in data['native'].items():
  file=pathlib.Path(root)/name
  safe_parents(file,pathlib.Path(root))
  file.parent.mkdir(parents=True,exist_ok=True);file.write_bytes(dec(content));os.chmod(file,0o600)
print('restored complete' if complete() else 'restored')`;
	try {
		const result = await host.exec(`python3 -c ${quote(script)}`, 120_000);
		if (
			result.exitCode === 4 &&
			result.stdout.includes("checkpoint-base-missing")
		)
			throw new CheckpointBaseMissing();
		if (result.exitCode !== 0 || !result.stdout.includes("restored"))
			throw new Error("Checkpoint restore failed; no agent turn was started.");
		return { complete: result.stdout.includes("restored complete") };
	} finally {
		await host.exec(`rm -f ${quote(transfer)}`, 10_000).catch(() => undefined);
	}
}
