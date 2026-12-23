import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { resolveActiveDisposableWorktree } from './git-worktree.js';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { captureDisposableCheckoutSnapshot } from './checkout-snapshot.js';
import { createPrivateRoot, result, summarizeProcess, type JudgeReasonCode, type JudgeResult } from './judges.js';
import { runBoundedProcess } from './process-runner.js';
import { parseVitestSummary, validateVitestJudge, VITEST_LIMITS, VITEST_NODE_VERSION, VITEST_POLICY_VERSION, VITEST_RUNTIME_VERSION, type VitestJudgeSummary } from './vitest-policy.js';
import type { TaskExecutionLimits, VitestJudge } from './types.js';
const RUNNER_ROOT = fileURLToPath(new URL('../../', import.meta.url));
/** Dependency preparation precedes patch attestation; no installation or repository scripts run. */
export function prepareVitestDependencies(worktreePath: string): void {
  const root = resolveActiveDisposableWorktree(worktreePath);
  const destination = join(root, 'node_modules');
  if (existsSync(destination))
    throw new Error('A control checkout must not supply its own dependencies');
  try {
    lstatSync(destination);
    throw new Error('A control checkout must not supply a dependency alias');
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error;
  }
  symlinkSync(realpathSync(join(RUNNER_ROOT, 'node_modules')), destination, 'dir');
  appendFileSync(join(root, '.git', 'info', 'exclude'), '\n/node_modules\n');
}
function runtimeIdentity(): string {
  const hash = createHash('sha256');
  const walk = (root: string): void => {
    for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(root, entry.name);
      if (entry.isSymbolicLink())
        throw new Error('Unpinned framework directory alias');
      if (entry.isDirectory())
        walk(path);
      else if (entry.isFile())
        hash.update(JSON.stringify([relative(RUNNER_ROOT, path), createHash('sha256').update(readFileSync(path)).digest('hex')]));
    }
  };
  for (const name of ['vitest', '@vitest/runner', '@vitest/mocker', 'vite']) {
    const dir = join(RUNNER_ROOT, 'node_modules', name);
    const metadata = readFileSync(join(dir, 'package.json'), 'utf8');
    if (name !== 'vite' && JSON.parse(metadata).version !== VITEST_RUNTIME_VERSION)
      throw new Error('Unexpected Vitest package version');
    hash.update(metadata);
    walk(join(dir, 'dist'));
  }
  for (const path of ['package-lock.json', 'benchmarks/task-success/vitest-policy.ts', 'benchmarks/task-success/vitest-judge.ts', 'benchmarks/task-success/process-runner.ts', 'benchmarks/task-success/judges.ts', 'benchmarks/task-success/schema.ts', 'benchmarks/task-success/qualification-runner.ts', 'benchmarks/task-success/git-worktree.ts', 'benchmarks/task-success/checkout-snapshot.ts']) {
    hash.update(JSON.stringify([path, createHash('sha256').update(readFileSync(join(RUNNER_ROOT, path))).digest('hex')]));
  }
  return hash.update(process.versions.node).digest('hex');
}
function runnerSource(root: string, childRoot: string, runtimeSha256: string, judge: VitestJudge): string {
  const expected = judge.tests.map(test => ({ path: join(childRoot, 'tests', test.path), label: test.path }));
  return `import { startVitest } from ${JSON.stringify(pathToFileURL(join(RUNNER_ROOT, 'node_modules/vitest/dist/node.js')).href)};
import {createHash} from 'node:crypto';
import {isBuiltin} from 'node:module';
import {writeSync} from 'node:fs';
const expected=${JSON.stringify(expected)};
const roots=${JSON.stringify([{ path: root, token: '<repo>' }, { path: childRoot, token: '<runner>' }])};
const events=new Map();let eventCount=0;let summary=null;let runEnds=0;
const normalize=value=>roots.reduce((text,entry)=>text.split(entry.path).join(entry.token),String(value));
const empty=()=>({actual:0,executed:0,passed:0,failed:0,skipped:0,todo:0,suites:0,failedSuites:0,cancelled:0});
const forbidden=options=>options && (options.mode==='only' || options.fails || options.concurrent || options.shuffle || options.retry || options.repeats);
const timed=errors=>(errors??[]).some(e=>/^(Test|Hook) timed out in /.test(String(e.message)));
const reporter={
 onTestCaseResult(test){eventCount++;if(eventCount<=100000){if(events.has(test.id))events.set(test.id,'duplicate');else events.set(test.id,test.result().state);}},
 onUserConsoleLog(log){(log.type==='stderr'?process.stderr:process.stdout).write(log.content);},
 onTestRunEnd(modules,unhandled,reason){
  runEnds++;
  const total={...empty(),loadFailures:0};const files=[];const digest=createHash('sha256');let invalid=null;
  const mark=value=>{invalid??=value};
  if(runEnds!==1 || modules.length!==expected.length || new Set(modules.map(m=>m.moduleId)).size!==expected.length)mark('event-inconsistent');
  if(eventCount>100000)mark('event-limit');
  if(reason==='interrupted')mark('interrupted');
  if(unhandled.length)mark('framework-error');
  let observed=0;
  for(const target of expected){
   const module=modules.find(m=>m.moduleId===target.path);const counts=empty();let fileInvalid=false;
   if(!module){mark('load-failure');fileInvalid=true;total.loadFailures++;}
   else{
    const tests=[...module.children.allTests()];const suites=[...module.children.allSuites()];
    counts.suites=suites.length;
    if(forbidden(module.options)||suites.some(s=>forbidden(s.options))||tests.some(t=>forbidden(t.options))) {mark('forbidden-options');fileInvalid=true;}
    const moduleErrors=module.errors()??[];
    if(moduleErrors.length){
     mark(moduleErrors.some(e=>/No test (suite|files|tests) (found|were found)/i.test(String(e.message)))?'zero-tests':'load-failure');
     total.loadFailures++;fileInvalid=true;
    }
    for(const suite of suites){if((suite.errors()??[]).length){counts.failedSuites++;mark('load-failure');fileInvalid=true;}}
    for(const test of tests){
     observed++;const res=test.result();counts.actual++;
     if(test.options.mode==='todo')counts.todo++;
     else if(res.state==='skipped')counts.skipped++;
     else if(res.state==='passed'){counts.passed++;counts.executed++;}
     else if(res.state==='failed'){counts.failed++;counts.executed++;}
     else{counts.cancelled++;mark('pending');fileInvalid=true;}
     if((res.errors??[]).some(e=>String(e.message).startsWith('[Vitest] Unexpected .only modifier.'))){mark('forbidden-options');fileInvalid=true;}
     if(!['skipped','pending'].includes(res.state) && events.get(test.id)!==res.state){mark('event-inconsistent');fileInvalid=true;}
     if(timed(res.errors)){mark('timed-out');fileInvalid=true;}
     digest.update(JSON.stringify([target.label,normalize(test.fullName),test.location??null,res.state,test.options.mode])+ '\\n');
    }
    if(counts.actual===0){mark('zero-tests');fileInvalid=true;}
    else if(counts.executed===0){mark(counts.skipped>0?'all-skipped':'only-todo');fileInvalid=true;}
    if(module.state()==='failed' && counts.failed===0 && !fileInvalid){mark('load-failure');fileInvalid=true;total.loadFailures++;}
    if(module.state()==='pending' || module.state()==='queued'){mark('pending');fileInvalid=true;}
   }
   for(const key of Object.keys(counts))total[key]+=counts[key];
   files.push({path:target.label,outcome:fileInvalid?'invalid':counts.failed?'fail':'pass',signal:null,counts});
  }
  if(events.size>observed)mark('event-inconsistent');
  let classification=invalid?'invalid':total.failed?'fail':'pass';
  if(classification==='pass' && reason!=='passed'){mark('event-inconsistent');classification='invalid';}
  if(classification==='fail' && reason!=='failed'){mark('event-inconsistent');classification='invalid';}
  const runnerSuccess=reason==='passed';
  digest.update(JSON.stringify({classification,invalid,counts:total,files,runnerSuccess}));
  summary={schemaVersion:1,policyVersion:${JSON.stringify(VITEST_POLICY_VERSION)},nodeVersion:process.versions.node,vitestVersion:${JSON.stringify(VITEST_RUNTIME_VERSION)},runtimeSha256:${JSON.stringify(runtimeSha256)},classification,invalidReason:invalid,counts:total,files,eventDigest:digest.digest('hex'),runnerSuccess};
 }
};
let ctx;
try{
 ctx=await startVitest('test',expected.map(t=>t.path),{
  config:false,root:${JSON.stringify(childRoot)},run:true,watch:false,reporters:[reporter],provide:{taskRoot:${JSON.stringify(root)}},
  include:expected.map(t=>t.path.slice(${childRoot.length + 1})),exclude:[],setupFiles:[],globalSetup:[],
  pool:'forks',maxWorkers:1,fileParallelism:false,isolate:true,execArgv:[],retry:0,
  allowOnly:false,passWithNoTests:false,update:false,coverage:{enabled:false},
  sequence:{shuffle:false,seed:0},testTimeout:10000,hookTimeout:10000,
 },{
  configFile:false,envDir:false,cacheDir:${JSON.stringify(join(childRoot, 'vite-cache'))},
  resolve:{alias:[{find:/^@task(?=\\/)/,replacement:${JSON.stringify(root)}}]},
  esbuild:{tsconfigRaw:{compilerOptions:{target:'ES2022',module:'ESNext'}}},
  server:{fs:{allow:${JSON.stringify([root, childRoot, join(RUNNER_ROOT, 'node_modules')])}}},
  plugins:[{name:'runner-owned-dependencies',enforce:'pre',async resolveId(id){
   if(id.startsWith('.')||id.startsWith('/')||id.startsWith('\\0')||id.startsWith('#')||isBuiltin(id))return null;
   return this.resolve(id,${JSON.stringify(join(RUNNER_ROOT, 'package.json'))},{skipSelf:true});
  }}],
 });
 await ctx.close();ctx=null;
 if(summary){const data=Buffer.from(JSON.stringify(summary));if(data.length>${VITEST_LIMITS.maxSummaryBytes})throw new Error('Summary limit');let n=0;while(n<data.length)n+=writeSync(3,data,n,data.length-n);process.exitCode=summary.classification==='pass'?0:1;}
 else process.exitCode=2;
}catch(error){console.error(error);process.exitCode=2;}
finally{if(ctx)await ctx.close();}
`;
}
function invalidReason(summary: VitestJudgeSummary): JudgeReasonCode {
  switch (summary.invalidReason) {
    case 'zero-tests': return 'judge_zero_tests';
    case 'all-skipped': return 'judge_all_tests_skipped';
    case 'only-todo': return 'judge_only_todo';
    case 'load-failure':
    case 'framework-error': return 'judge_test_load_failure';
    case 'timed-out': return 'judge_timed_out';
    case 'forbidden-options': return 'judge_configuration_invalid';
    case 'event-limit': return 'judge_event_limit';
    case 'pending':
    case 'interrupted': return 'judge_test_cancelled';
    default: return 'judge_stream_invalid';
  }
}
export async function evaluateVitestJudge(judge: VitestJudge, root: string, execution: TaskExecutionLimits, startedAt: number): Promise<JudgeResult> {
  if (!validateVitestJudge(judge) || judge.policyId !== VITEST_POLICY_VERSION)
    return result(startedAt, 'invalid', 'judge_configuration_invalid');
  if (process.versions.node !== VITEST_NODE_VERSION || process.platform === 'win32')
    return result(startedAt, 'invalid', 'judge_runtime_unsupported');
  let runtimeSha256: string;
  try {
    runtimeSha256 = runtimeIdentity();
  }
  catch {
    return result(startedAt, 'invalid', 'judge_runtime_unsupported');
  }
  const before = captureDisposableCheckoutSnapshot(root);
  const scratch = createPrivateRoot('spacefolding-vitest-judge-');
  let judged: JudgeResult;
  try {
    for (const dir of ['home', 'tmp', 'tests'])
      mkdirSync(join(scratch, dir), { mode: 0o700 });
    writeFileSync(join(scratch, 'package.json'), JSON.stringify({ type: 'module' }), { flag: 'wx', mode: 0o600 });
    for (const test of judge.tests) {
      const path = join(scratch, 'tests', test.path);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, test.content, { flag: 'wx', mode: 0o600 });
    }
    const launcher = join(scratch, 'runner.mjs');
    writeFileSync(launcher, runnerSource(root, scratch, runtimeSha256, judge), { flag: 'wx', mode: 0o600 });
    const child = await runBoundedProcess({
      executable: process.execPath, args: [launcher], cwd: root,
      environment: { homeDir: join(scratch, 'home'), tempDir: join(scratch, 'tmp'), allowlist: execution.envAllowlist },
      timeoutMs: execution.timeoutMs, maxOutputBytes: execution.maxOutputBytes, controlOutputMaxBytes: VITEST_LIMITS.maxSummaryBytes
    });
    const processSummary = summarizeProcess(child);
    const errors: Partial<Record<typeof child.status, JudgeReasonCode>> = {
      'timed-out': 'judge_timed_out', 'output-limit': 'judge_output_limit',
      'signaled': 'judge_signaled', 'spawn-error': 'judge_spawn_error', 'control-limit': 'judge_summary_invalid'
    };
    if (errors[child.status])
      judged = result(startedAt, 'invalid', errors[child.status]!, { process: processSummary });
    else if (!child.controlOutput || child.controlOutput.length === 0)
      judged = result(startedAt, 'invalid', 'judge_summary_missing', { process: processSummary });
    else {
      let parsed: unknown;
      try {
        parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(child.controlOutput));
      }
      catch {
        parsed = null;
      }
      const summary = parseVitestSummary(parsed, judge.tests.map(t => t.path));
      if (!summary)
        judged = result(startedAt, 'invalid', 'judge_summary_invalid', { process: processSummary });
      else if (summary.runtimeSha256 !== runtimeSha256 || runtimeIdentity() !== runtimeSha256)
        judged = result(startedAt, 'invalid', 'judge_summary_mismatch', { process: processSummary, vitestSummary: summary });
      else if (summary.classification === 'invalid')
        judged = result(startedAt, 'invalid', invalidReason(summary), { process: processSummary, vitestSummary: summary });
      else if (child.status !== (summary.classification === 'pass' ? 'exited' : 'nonzero') || child.exitCode !== (summary.classification === 'pass' ? 0 : 1))
        judged = result(startedAt, 'invalid', 'judge_summary_mismatch', { process: processSummary, vitestSummary: summary });
      else
        judged = result(startedAt, summary.classification, summary.classification === 'pass' ? 'judge_passed' : 'judge_tests_failed', { process: processSummary, vitestSummary: summary });
    }
  }
  catch {
    judged = result(startedAt, 'invalid', 'judge_infrastructure_error');
  }
  try {
    const after = captureDisposableCheckoutSnapshot(root);
    if (before.semanticSha256 !== after.semanticSha256 || before.mutationSha256 !== after.mutationSha256)
      judged = { ...judged, outcome: 'invalid', reasonCode: 'judge_checkout_mutated' };
  }
  catch {
    judged = { ...judged, outcome: 'invalid', reasonCode: 'judge_checkout_mutated' };
  }
  try {
    rmSync(scratch, { recursive: true, force: true });
  }
  catch {
    return { ...judged, outcome: 'invalid', reasonCode: 'judge_scratch_cleanup_failed' };
  }
  return judged;
}
