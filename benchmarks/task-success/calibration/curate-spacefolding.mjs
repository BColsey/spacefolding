import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateTaskSuccessDiffContent } from '../diff-parser.ts';
import { parseTaskSuccessDataset } from '../schema.ts';

// Calibration only. These source-reviewed witnesses are not an unseen holdout or an agent evaluation.
const root = fileURLToPath(new URL('./', import.meta.url));
const version = process.argv[2] ?? 'v1';
if (!/^v[1-9][0-9]*$/.test(version)) throw new Error('Use an explicit curation version vN');
const raw = readFileSync(root + 'spacefolding-drafts.json');
const drafts = JSON.parse(raw);
const sha = value => createHash('sha256').update(value).digest('hex');
const cases = [];
function add(id, text, witness, needle, replacement, scope) {
  cases.push({ id, text, witness, needle, replacement, scope });
}
const prelude = "import {it,expect,vi} from 'vitest';\n";
const chunkFixture = `
const chunk=(id,text='helium signal')=>({id,text,source:'file',type:'code',tokensEstimate:4,timestamp:1,lastAccessed:1,parentId:null,childrenIds:[],metadata:{}});
`;
const mcpFixture = prelude + chunkFixture + `
import * as api from '@task/src/mcp/server.ts';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
const item={...chunk('isotope-a'),path:'lib/helium.ts'};
const retrieved=()=>({chunks:[item],totalTokens:4,budget:100,hardBudget:100,utilization:0.04,tiers:new Map([[item.id,'hot']]),
 retrieval:[{chunkId:item.id,score:1,sources:['fts','structural'],sourceScores:{fts:0.2,structural:0.8,final:1},reasons:['matched']}],
 omitted:[],dropped:[],compressed:[],warnings:[]});
function pipeline(n=1){return {getStats:vi.fn(()=>({totalChunks:n,totalTokensEstimate:4,files:[],oldestTimestamp:1,newestTimestamp:1})),
 retrieve:vi.fn(async()=>retrieved()),iterativeRetrieve:vi.fn(async()=>({rounds:[],finalChunks:[],finalTiers:new Map(),totalTokens:0,budget:100})),getRelevantMemory:vi.fn(async()=>({chunks:[],explanations:[]})),
 processContext:vi.fn(async()=>({hot:[item.id],warm:[],cold:[],scores:{[item.id]:0.7},reasons:{[item.id]:['selected']}})),
 explainRouting:vi.fn(async()=>({routing:[{chunkId:item.id,tier:'hot',score:0.7,reasons:[]}],summary:'calibration'})),
 getSymbolsForChunk:vi.fn(()=>[{name:'HeliumSignal',kind:'function'}]),getAllChunks:vi.fn(()=>[item]),
 ingest:vi.fn(async()=>item),ingestDirectory:vi.fn(async()=>({files:1,chunks:[item.id],skipped:0})),ingestProject:vi.fn(async()=>({files:1,chunks:[item.id],skipped:0,codeFiles:1,projectContextFiles:0}))};}
async function session(p,fn){const create=api.createMCPServer??api.createSpacefoldingServer;expect(typeof create).toBe('function');
 const server=create(p),client=new Client({name:'calibration-wire-client',version:'1.0'});const [a,b]=InMemoryTransport.createLinkedPair();
 await server.connect(b);await client.connect(a);try{return await fn(client);}finally{await client.close();await server.close();}}
async function call(p,name,args){return session(p,async client=>{const r=await client.callTool({name,arguments:args});expect(r.isError).not.toBe(true);return {...r,body:JSON.parse(r.content.find(c=>c.type==='text').text)};});}
`;
const pipelineFixture = prelude + chunkFixture + `
import {PipelineOrchestrator} from '@task/src/pipeline/orchestrator.ts';
function harness(initial=[]){const data=new Map(initial.map(c=>[c.id,c]));const links=[];const embedded=[];
 const storage={getAllChunks:()=>[...data.values()],getChunk:id=>data.get(id),storeChunk:c=>data.set(c.id,c),updateChunk:c=>data.set(c.id,c),
 deleteCodeStructure:vi.fn(),storeCodeStructure:vi.fn(),storeEmbedding:(id)=>embedded.push(id),storeDependency:l=>links.push(l),
 getDependencies:id=>links.filter(l=>l.fromId===id||l.toId===id),storeRoutingDecision:vi.fn(),storeCompression:vi.fn(),
 queryChunks:()=>[...data.values()],deleteChunks:vi.fn(),getCodeSymbols:()=>[],getCodeReferences:()=>[],getAllCodeSymbols:()=>[],getAllCodeReferences:()=>[],
 searchByVector:()=>initial.slice(0,50).map(c=>({chunkId:c.id,score:1})),getChunkCount:()=>data.size};
 const scorer={scoreChunks:vi.fn(async(_task,chunks)=>({scores:Object.fromEntries(chunks.map(c=>[c.id,0.7])),reasons:Object.fromEntries(chunks.map(c=>[c.id,[]]))}))};
 const router={route:(_scores,reasons,chunks)=>({hot:chunks.map(c=>c.id),warm:[],cold:[],scores:_scores,reasons})};
 const embedding={embed:async()=>[1,0],embedBatch:async texts=>texts.map(()=>[1,0])};
 const p=new PipelineOrchestrator(storage,scorer,router,{}, {analyze:()=>[]},{},embedding,'calibration');
 return {p,storage,scorer,data,links,embedded};}
`;
const graphFixture = prelude + chunkFixture + `
import {HybridRetriever} from '@task/src/core/retriever.ts';
function graph(seeds,edges){const storage={searchByText:()=>[],searchByLexical:()=>[],getAllChunks:()=>seeds,getDependencies:id=>edges.filter(e=>e.fromId===id||e.toId===id),getChunk:id=>chunk(id)};
 return new HybridRetriever(storage,{embed:async()=>[1,0],embedBatch:async()=>[]});}
`;

add('D0012','If the local compression sidecar cannot start, reject its compression request promptly and release its startup timer. Do not leave callers waiting for a ready signal.',
 prelude + `import {EventEmitter} from 'node:events';import {PassThrough} from 'node:stream';
 const state=vi.hoisted(()=>({child:null}));vi.mock('node:child_process',()=>({spawn:()=>state.child}));
 import {LlmLinguaCompressionProvider} from '@task/src/providers/llmlingua-compression.ts';
 it('settles a failed launch and releases its timer',async()=>{vi.useFakeTimers();const c=new EventEmitter();Object.assign(c,{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:vi.fn()});state.child=c;
 const p=new LlmLinguaCompressionProvider('fixture','/not-a-python');let outcome='pending',failure;const pending=p.compress({text:'summarize'},[]).then(()=>{outcome='pass'},e=>{outcome='reject';failure=e});
 let emitted=false;try{try{c.emit('error',Object.assign(new Error('launch unavailable'),{code:'ENOENT'}));emitted=true;}catch{}await vi.advanceTimersByTimeAsync(0);
 expect(emitted).toBe(true);expect(outcome).toBe('reject');expect(failure).toBeInstanceOf(Error);expect(vi.getTimerCount()).toBe(0);if(outcome!=='pending')await pending;
 }finally{p.close();vi.clearAllTimers();vi.useRealTimers();}});`,
 '+        clearTimeout(timeout);','+        void timeout;','Startup error settlement and timer cleanup; mocked child-process boundary, no model execution.');

add('D0017','Make retrieved context available as structured chunk metadata and resource links. The concise text view must keep chunk content while leaving detailed source scores in structured data.',
 mcpFixture + `it('publishes structured content alongside concise text',async()=>{const p=pipeline();const r=await call(p,'retrieve_context',{query:'helium',response_format:'concise'});
 expect(r.structuredContent.chunks[0]).toMatchObject({id:item.id,path:item.path,symbol:'HeliumSignal',tier:'hot'});
 expect(r.structuredContent.scores[item.id]).toMatchObject({fts:0.2,structural:0.8});expect(r.content.some(c=>c.type==='resource_link'&&c.uri.endsWith(item.id))).toBe(true);
 expect(r.body.chunks[0].text).toBe(item.text);expect(r.body.chunks[0].retrievalScores).toBeUndefined();});`,
 '+    if (e.retrieval?.sourceScores) scores[e.chunk.id] = e.retrieval.sourceScores;', '+    if (e.retrieval?.sourceScores) scores[e.chunk.id] = {};','Structured retrieval response and concise-score separation; not the entire MCP interface.');

add('D0018','Expose the indexed symbols belonging to a requested chunk for client display. Unknown or unavailable structure should return an empty collection instead of breaking the caller.',
 pipelineFixture + `it('returns only the requested stored symbols and tolerates missing structure',()=>{const h=harness();const p=h.p;expect(typeof p.getSymbolsForChunk).toBe('function');
 const stored=[{name:'XenonGate',kind:'function',chunkId:'wanted'}];h.storage.getCodeSymbols=vi.fn(id=>{if(id==='broken')throw new Error('unavailable');return id==='wanted'?stored:[]});
 expect(p.getSymbolsForChunk('wanted')).toEqual(stored);expect(p.getSymbolsForChunk('unknown')).toEqual([]);expect(p.getSymbolsForChunk('broken')).toEqual([]);});`,
 '+      return this.storage.getCodeSymbols(chunkId);','+      return [];','New public symbol lookup API, not a pre-existing runtime regression.');

add('D0019','Validate an optional retrieval verbosity setting: concise and detailed are supported, omission is valid, and unknown values or non-strings must be rejected.',
 prelude + `import {validateArgs} from '@task/src/mcp/server.ts';it('validates the supplied response format',()=>{
 for(const format of ['concise','detailed',undefined])expect(validateArgs({query:'helium',response_format:format},'retrieve_context')).toBeUndefined();
 for(const format of ['brief',17,null])expect(validateArgs({query:'helium',response_format:format},'retrieve_context')).toEqual(expect.any(String));});`,
 '+    if (!VALID_RESPONSE_FORMATS.includes(args.response_format as typeof VALID_RESPONSE_FORMATS[number])) {',
 "+    if (!VALID_RESPONSE_FORMATS.includes('detailed' as typeof VALID_RESPONSE_FORMATS[number])) {",'Runtime input validation only; this commit does not yet implement concise output.');

add('D0020','Add batch insertion of new vectors to the native index and fallback index. Native batches must be atomic on invalid dimensions and keep their size consistent with persisted entries.',
 prelude + `import Database from 'better-sqlite3';import {BruteForceVectorIndex,tryCreateSqliteVecIndex} from '@task/src/storage/vector-index.ts';
 it('inserts new native vectors atomically and counts entries',()=>{const db=new Database(':memory:');try{db.exec('CREATE TABLE chunk_embeddings(chunkId TEXT PRIMARY KEY, embedding BLOB, dimensions INTEGER)');
 const index=tryCreateSqliteVecIndex(db,2);expect(index).not.toBeNull();expect(typeof index.addMany).toBe('function');
 index.addMany([{chunkId:'east',embedding:[1,0]},{chunkId:'north',embedding:[0,1]}]);expect(index.size()).toBe(2);expect(index.search([1,0],2)[0].chunkId).toBe('east');
 expect(()=>index.addMany([{chunkId:'tentative',embedding:[-1,0]},{chunkId:'bad',embedding:[1]}])).toThrow();
 expect(index.size()).toBe(2);expect(db.prepare('SELECT count(*) AS n FROM vec_chunk_embeddings').get().n).toBe(2);
 const memory=new BruteForceVectorIndex(2);expect(typeof memory.addMany).toBe('function');memory.addMany([{chunkId:'a',embedding:[1,0]},{chunkId:'b',embedding:[0,1]}]);expect(memory.size()).toBe(2);
 }finally{db.close();}});`,
 '+    this.setCount(this.count + added);','+    this.setCount(this.count + added + 1);','Native new-ID batch atomicity/count plus fallback normal insertion; duplicate-ID upserts are deliberately not certified.');

add('D0025','Forward retrieval selection options and token budgets consistently through composite context requests and folded scoring, preserving the requested scope and budget.',
 mcpFixture + `it('keeps composite selection and scoring budget in sync',async()=>{const p=pipeline();await call(p,'retrieve_context',{query:'helium',score:true,maxTokens:321});
 expect(p.processContext.mock.calls[0][0].maxTokens).toBe(321);p.retrieve.mockClear();
 const r=await call(p,'get_context_for_task',{task:'helium',topK:7,returnLimit:3,maxHops:0,maxTokens:321});
 expect(p.retrieve.mock.calls[0]).toEqual(['helium',321,expect.objectContaining({topK:7,returnLimit:3,maxHops:0})]);expect(r.body.chunks[0].id).toBe(item.id);});`,
 '+              { text: query, ...(maxTokens !== undefined ? { maxTokens } : {}) },','+              { text: query },','Composite selection and folded-score budget forwarding; not every unrelated cleanup hunk.');

add('D0026','Advertise the compact four-tool interface while keeping legacy ingestion callable. Unified item ingestion and its legacy alias should dispatch to the same underlying ingest operation.',
 mcpFixture + `it('advertises canonical tools without breaking legacy item ingest',async()=>{const p=pipeline();await session(p,async client=>{const list=await client.listTools();
 expect(list.tools.map(t=>t.name).sort()).toEqual(['get_context_for_task','get_relevant_memory','ingest','retrieve_context']);});
 const a=await call(p,'ingest',{mode:'item',content:'helium note'});const b=await call(p,'ingest_context',{source:'inline',text:'legacy note'});
 expect(a.body).toMatchObject({chunkId:item.id,mode:'item'});expect(b.body.chunkId).toBe(item.id);expect(p.ingest).toHaveBeenCalledTimes(2);});`,
 '+    tools: CANONICAL_TOOL_DEFINITIONS,','+    tools: TOOL_DEFINITIONS,','Advertised interface and real canonical/alias dispatch; not every new path-ingest mode.');

add('D0027','Allow retrieval callers to request routing explanation and scoring in the same response. Do not run those extra operations unless their flags are enabled.',
 mcpFixture + `it('folds both optional operations only when requested',async()=>{const p=pipeline();let r=await call(p,'retrieve_context',{query:'helium',explain:true,score:true});
 expect(r.body.routingExplanation.routing[0].chunkId).toBe(item.id);expect(r.body.routing.hot).toEqual([item.id]);expect(p.explainRouting).toHaveBeenCalledTimes(1);expect(p.processContext).toHaveBeenCalledTimes(1);
 await call(p,'retrieve_context',{query:'helium'});expect(p.explainRouting).toHaveBeenCalledTimes(1);expect(p.processContext).toHaveBeenCalledTimes(1);});`,
 '+          const explain = args!.explain === true;','+          const explain = false;','Executable optional explain/score folding and absence of unwanted calls.');

add('D0028','When iterative retrieval is requested against an empty index, return an explicit empty-index recovery response without invoking retrieval. A populated index must still use normal retrieval.',
 mcpFixture + `it('distinguishes empty index from an ordinary empty iterative result',async()=>{const empty=pipeline(0);let r=await call(empty,'iterative_retrieve',{query:'helium'});
 expect(r.body.empty).toBe(true);expect(r.body.chunks).toEqual([]);expect(r.body.suggestedTools.length).toBeGreaterThan(0);expect(empty.iterativeRetrieve).not.toHaveBeenCalled();
 const populated=pipeline(2);r=await call(populated,'iterative_retrieve',{query:'helium'});expect(r.body.empty).not.toBe(true);expect(populated.iterativeRetrieve).toHaveBeenCalledTimes(1);});`,
 '+          if (pipeline.getStats().totalChunks === 0) {','+          if (pipeline.getStats().totalChunks >= 0) {','Iterative empty-index recovery only; annotations are not used as the behavioral witness.');

add('D0029','Both ordinary context retrieval and archived-memory lookup should distinguish an unpopulated index from a populated index with no matches, and give recovery guidance only for the former.',
 mcpFixture + `it('handles an unpopulated index in both read paths',async()=>{for(const [name,args,method] of [['retrieve_context',{query:'helium'},'retrieve'],['get_relevant_memory',{task:{text:'helium'}},'getRelevantMemory']]){
 const p=pipeline(0);let r=await call(p,name,args);expect(r.body.empty).toBe(true);expect(r.body.chunks).toEqual([]);expect(r.body.suggestedTools.length).toBeGreaterThan(0);expect(p[method]).not.toHaveBeenCalled();
 const q=pipeline(1);r=await call(q,name,args);expect(r.body.empty).not.toBe(true);expect(q[method]).toHaveBeenCalledTimes(1);}});`,
 '+          if (pipeline.getStats().totalChunks === 0) {','+          if (pipeline.getStats().totalChunks >= 0) {','Two read-handler empty-index guards, not annotation text.');

add('D0032','Reuse the persisted native vector index when dimensions are unchanged, while rebuilding correctly when the embedding dimension changes. Reopening must preserve ranking without dropping and recreating its tables.',
 prelude + `import Database from 'better-sqlite3';import {tryCreateSqliteVecIndex} from '@task/src/storage/vector-index.ts';
 it('reuses actual tables but rebuilds a dimension switch',()=>{const db=new Database(':memory:');try{db.exec('CREATE TABLE chunk_embeddings(chunkId TEXT PRIMARY KEY, embedding BLOB, dimensions INTEGER)');
 const put=db.prepare('INSERT INTO chunk_embeddings VALUES (?,?,?)');put.run('two',Buffer.from(new Float32Array([1,0]).buffer),2);put.run('three',Buffer.from(new Float32Array([0,1,0]).buffer),3);
 const first=tryCreateSqliteVecIndex(db,2);expect(first).not.toBeNull();expect(first.search([1,0],2).map(r=>r.chunkId)).toEqual(['two']);
 const schema=db.pragma('schema_version',{simple:true});const reopened=tryCreateSqliteVecIndex(db,2);expect(reopened).not.toBeNull();expect(db.pragma('schema_version',{simple:true})).toBe(schema);expect(reopened.search([1,0],2).map(r=>r.chunkId)).toEqual(['two']);
 const changed=tryCreateSqliteVecIndex(db,3);expect(changed).not.toBeNull();expect(changed.search([0,1,0],2).map(r=>r.chunkId)).toEqual(['three']);
 }finally{db.close();}});`,
 '+      && Number(storedDimRaw) === this.dimensionCount','+      && Number(storedDimRaw) > 0','Actual SQLite schema/ranking effects at constant and changed dimensions; not a counter-only assertion.');

add('D0036','Use available bulk structural lookups instead of per-chunk reads, but preserve per-chunk fallback when a bulk lookup fails. Treat caches as request-local so later corpus updates can be observed.',
 prelude + chunkFixture + `import {HybridRetriever} from '@task/src/core/retriever.ts';import {DeterministicEmbeddingProvider} from '@task/src/providers/deterministic-embedding.ts';
 it('batches and then falls back without pinning a stale request cache',async()=>{const chunks=[chunk('x','VioletManifest'),chunk('y','other entry')];const symbols=[{id:'symbol-x',chunkId:'x',name:'VioletManifest',kind:'class',path:'lib/x.ts',startLine:1,endLine:1}];
 const storage={getAllChunks:()=>chunks,searchByLexical:()=>[{chunkId:'x',score:1}],searchByText:()=>[],searchByStructure:()=>[],
 getAllCodeSymbols:vi.fn(()=>symbols),getAllCodeReferences:vi.fn(()=>[]),getCodeSymbols:vi.fn(id=>symbols.filter(s=>s.chunkId===id)),getCodeReferences:vi.fn(()=>[])};
 const r=new HybridRetriever(storage,new DeterministicEmbeddingProvider());expect((await r.retrieve('VioletManifest',{strategy:'structural',topK:5})).length).toBeGreaterThan(0);
 expect(storage.getAllCodeSymbols.mock.calls.length).toBeGreaterThan(0);expect(storage.getCodeSymbols).not.toHaveBeenCalled();expect(storage.getCodeReferences).not.toHaveBeenCalled();
 storage.getAllCodeSymbols.mockImplementation(()=>{throw new Error('bulk unavailable')});storage.getAllCodeReferences.mockImplementation(()=>{throw new Error('bulk unavailable')});
 await r.retrieve('VioletManifest',{strategy:'structural',topK:5});expect(storage.getCodeSymbols.mock.calls.length).toBeGreaterThan(0);expect(storage.getCodeReferences.mock.calls.length).toBeGreaterThan(0);});`,
 '+      symbolsBatched = false;','+      symbolsBatched = true;','Public deterministic retrieval and storage I/O boundary; not model-quality evidence.');

add('D0038','When scoring receives an explicit subset of chunk IDs, score and persist routing only for those chunks, even outside the usual top-candidate shortlist. Empty or unknown-only selections must have no side effects.',
 pipelineFixture + `it('applies selection before scoring and routing',async()=>{const initial=Array.from({length:61},(_,i)=>chunk('scope-'+i));const h=harness(initial);const selected=initial[60].id;
 const result=await h.p.processContext({text:'helium'},undefined,{chunkIds:[selected]});expect(result.hot).toEqual([selected]);expect(h.scorer.scoreChunks.mock.calls[0][1].map(c=>c.id)).toEqual([selected]);
 expect(h.storage.storeRoutingDecision.mock.calls.map(c=>c[0])).toEqual([selected]);h.scorer.scoreChunks.mockClear();h.storage.storeRoutingDecision.mockClear();
 for(const ids of [[],['not-present']]){expect((await h.p.processContext({text:'helium'},undefined,{chunkIds:ids})).hot).toEqual([]);}
 expect(h.scorer.scoreChunks).not.toHaveBeenCalled();expect(h.storage.storeRoutingDecision).not.toHaveBeenCalled();});`,
 '+      candidateChunks = allChunks.filter((chunk) => selected.has(chunk.id));','+      candidateChunks = allChunks.filter((chunk) => !selected.has(chunk.id));','Explicit score-context selection only; other startup/web/ranking hunks are not certified.');

add('D0043','Reject malformed graph updates and empty compression selections before processing. Validate every dependency entry, allow a finite zero weight, and reject non-finite weights.',
 prelude + `import {validateArgs} from '@task/src/mcp/server.ts';it('validates every graph edge without rejecting zero weight',()=>{const edge={fromId:'argon-a',toId:'argon-b',type:'references',weight:0};const args={chunkId:'argon-a',operation:'add',dependencies:[edge]};
 expect(validateArgs(args,'update_context_graph')).toBeUndefined();for(const bad of [{...args,operation:'merge'},{...args,dependencies:[]},{...args,dependencies:[edge,{...edge,toId:' '}]},{...args,dependencies:[{...edge,weight:Infinity}]},{...args,dependencies:[{...edge,type:'unknown'}]}])expect(validateArgs(bad,'update_context_graph')).toEqual(expect.any(String));
 expect(validateArgs({task:{text:'compress'},chunkIds:[]},'compress_context')).toEqual(expect.any(String));expect(validateArgs({task:{text:'compress'},chunkIds:['argon-a']},'compress_context')).toBeUndefined();});`,
 "+      if (link.weight !== undefined && (typeof link.weight !== 'number' || !Number.isFinite(link.weight))) {",
 "+      if (link.weight !== undefined && (typeof link.weight !== 'number' || !Number.isFinite(link.weight) || link.weight === 0)) {",'Graph and compression runtime validation, including second-edge validation and zero weights.');

add('D0044','Leave an omitted retrieval token budget unset so adaptive budgeting can operate. Preserve explicit positive integer budgets and reject invalid numeric input.',
 prelude + `import {parseRetrieveCommandOptions} from '@task/src/cli/index.ts';it('distinguishes omitted from explicit retrieval budgets',()=>{expect(parseRetrieveCommandOptions({query:'helium'}).options.maxTokens).toBeUndefined();expect(parseRetrieveCommandOptions({query:'helium',maxTokens:'347'}).options.maxTokens).toBe(347);
 for(const maxTokens of ['0','-4','1.5','many'])expect(parseRetrieveCommandOptions({query:'helium',maxTokens}).error).toEqual(expect.any(String));});`,
 '+      maxTokens: maxTokens.value,','+      maxTokens: undefined,','Public CLI option parser; command execution/default injection is not certified by this witness.');

add('D0045','Index incoming split contexts by storing the parent without embedding it, embedding leaves, and creating deduplicated containment links only between present chunks. Child-only updates must link to existing parents.',
 pipelineFixture + `it('stores split trees without parent vectors or dangling containment',async()=>{const h=harness();const parent={...chunk('sprig-root'),metadata:{split:true},childrenIds:['sprig-a','sprig-b','sprig-a','absent']};const a={...chunk('sprig-a'),parentId:parent.id},b={...chunk('sprig-b'),parentId:parent.id};
 await h.p.processContext({text:'helium'},[b,parent,a]);expect(h.data.has(parent.id)).toBe(true);expect(h.embedded.sort()).toEqual([a.id,b.id]);expect(h.links.map(l=>[l.fromId,l.toId]).sort()).toEqual([[parent.id,a.id],[parent.id,b.id]].sort());
 const extra={...chunk('sprig-c'),parentId:parent.id};await h.p.processContext({text:'helium'},[extra]);expect(h.links.some(l=>l.fromId===parent.id&&l.toId===extra.id)).toBe(true);});`,
 '+        if (!incomingIds.has(toId) && !this.storage.getChunk(toId)) continue;','+        if (!incomingIds.has(toId) && !this.storage.getChunk(toId)) void 0;','Public process-context split indexing, native parent/leaf storage effects and containment.');

add('D0047','Explicit graph retrieval should traverse one hop when no hop limit is supplied. An explicit zero disables traversal; non-graph retrieval should not gain graph expansion by default.',
 graphFixture + `it('preserves explicit zero while defaulting graph traversal',async()=>{const r=graph([chunk('seed-argon')],[{fromId:'seed-argon',toId:'neighbor-neon',type:'references',weight:1}]);
 expect((await r.retrieve('helium',{strategy:'graph',topK:8})).map(x=>x.chunkId)).toContain('neighbor-neon');expect(await r.retrieve('helium',{strategy:'graph',maxHops:0,topK:8})).toEqual([]);
 expect(await r.retrieve('helium',{strategy:'text',topK:8})).toEqual([]);});`,
 "+    const maxHops = options.maxHops ?? (strategy === 'graph' ? 1 : 0);",
 "+    const maxHops = options.maxHops || (strategy === 'graph' ? 1 : 0);",'Public core graph default/zero behavior; not exhaustive CLI/orchestrator forwarding coverage.');

add('D0049','Forward web retrieval strategy, candidate limit, return limit and hop limit. Reject invalid options without invoking retrieval, while accepting an explicit zero-hop request.',
 prelude + `import {createWebRequestHandler} from '@task/src/web/server.ts';it('forwards validated web options and permits zero hops',async()=>{const p={retrieve:vi.fn(async()=>({chunks:[],tiers:new Map(),retrieval:[],omitted:[],dropped:[],compressed:[],totalTokens:0,budget:100,hardBudget:100,utilization:0}))};const handler=createWebRequestHandler(p);
 async function request(query){let status=0,body;await handler({method:'GET',url:'/api/retrieve?query=helium&'+query},{writeHead:n=>{status=n},end:t=>{body=JSON.parse(t)}});return {status,body};}
 expect((await request('strategy=graph&topK=9&returnLimit=3&maxHops=0')).status).toBe(200);expect(p.retrieve.mock.calls[0][2]).toMatchObject({strategy:'graph',topK:9,returnLimit:3,maxHops:0});
 for(const bad of ['strategy=bogus','topK=0','topK=2.5','returnLimit=-1','maxHops=-1','topK=9007199254740993']){p.retrieve.mockClear();expect((await request(bad)).status).toBe(400);expect(p.retrieve).not.toHaveBeenCalled();}});`,
 "+        const maxHops = parseIntegerParam(url.searchParams.get('maxHops'), 'maxHops', { allowZero: true });",
 "+        const maxHops = parseIntegerParam(url.searchParams.get('maxHops'), 'maxHops', { allowZero: false });",'Actual web handler forwarding and validation, without opening a server socket.');

add('D0050','Do not count starting graph seeds against the neighbor expansion allowance. Traverse unseen neighbors, avoid returning seed cycles as new context, and keep the requested bound.',
 graphFixture + `it('expands unseen neighbors even with a full seed set',async()=>{const seeds=Array.from({length:10},(_,i)=>chunk('root-'+i));const edges=seeds.flatMap((s,i)=>[{fromId:s.id,toId:'sprout-'+i,type:'references',weight:1},{fromId:s.id,toId:seeds[(i+1)%seeds.length].id,type:'references',weight:1}]);
 const r=graph(seeds,edges);const result=await r.retrieve('helium',{strategy:'graph',maxHops:1,topK:8});expect(result.length).toBeGreaterThan(1);expect(result.length).toBeLessThanOrEqual(8);expect(result.every(x=>x.chunkId.startsWith('sprout-'))).toBe(true);expect(new Set(result.map(x=>x.chunkId)).size).toBe(result.length);});`,
 '+          if (!visited.has(other) && results.length + nextFrontier.length < maxChunks) {',
 '+          if (visited.has(other) && results.length + nextFrontier.length < maxChunks) {','Public graph expansion under a seed-heavy budget and cyclic seed relationships.');

add('D0040','Directory ingestion must not follow file or directory symlinks into external content. Skip a symlink supplied as the root and always close the pipeline on normal and skipped-root paths.',
 prelude + `import {mkdtempSync,mkdirSync,writeFileSync,symlinkSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
 const state=vi.hoisted(()=>({inputs:[],closes:0}));
 vi.mock('@task/src/storage/repository.ts',()=>({createRepository:()=>({close(){}}),SQLiteRepository:class{close(){}}}));
 vi.mock('@task/src/pipeline/orchestrator.ts',()=>({PipelineOrchestrator:class{async ingest(...args){state.inputs.push(args);return {id:'mock-ingested',metadata:{},childrenIds:[]}}close(){state.closes++}}}));
 import {buildCLI} from '@task/src/cli/index.ts';
 it('keeps external symlink contents out of ingestion and closes resources',async()=>{vi.stubEnv('EMBEDDING_PROVIDER','deterministic');vi.stubEnv('COMPRESSION_PROVIDER','deterministic');
 const work=mkdtempSync(join(tmpdir(),'cal-symbolic-boundary-'));try{const inside=join(work,'inside'),external=join(work,'external');mkdirSync(inside);mkdirSync(external);writeFileSync(join(inside,'visible.ts'),'export const localValue = 5;');writeFileSync(join(external,'foreign.ts'),'export const foreignValue = 99;');
 symlinkSync(join(external,'foreign.ts'),join(inside,'linked.ts'),'file');symlinkSync(external,join(inside,'external-tree'),'dir');
 await buildCLI().parseAsync(['node','sf','--db',join(work,'index.db'),'ingest',inside]);expect(state.inputs.map(a=>a[1])).toEqual(['export const localValue = 5;']);expect(state.closes).toBe(1);
 state.inputs.length=0;const alias=join(work,'root-alias');symlinkSync(inside,alias,'dir');await buildCLI().parseAsync(['node','sf','--db',join(work,'index.db'),'ingest',alias]);expect(state.inputs).toEqual([]);expect(state.closes).toBe(2);
 }finally{rmSync(work,{recursive:true,force:true});vi.unstubAllEnvs();}});`,
 '+    if (stat.isSymbolicLink()) continue;','+    if (stat.isSymbolicLink()) void 0;','Real CLI ingestion dispatch and filesystem symlink checks with fake pipeline/storage; not an atomic filesystem no-follow guarantee.');

add('D0046','Continue directory and project ingestion when a nested directory becomes unreadable or an entry disappears, counting skipped inputs. Failure to read the requested root must still reject instead of looking like an empty successful index.',
 prelude + chunkFixture + `import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
 const faults=vi.hoisted(()=>({directory:null,entry:null}));
 vi.mock('node:fs',async original=>{const fs=await original();return {...fs,readdirSync:(path,...args)=>{if(String(path)===faults.directory)throw Object.assign(new Error('blocked'),{code:'EACCES'});return fs.readdirSync(path,...args)},lstatSync:(path,...args)=>{if(String(path)===faults.entry)throw Object.assign(new Error('vanished'),{code:'ENOENT'});return fs.lstatSync(path,...args)}};});
 import {PipelineOrchestrator} from '@task/src/pipeline/orchestrator.ts';
 it('skips nested faults but never swallows a root failure',async()=>{const root=mkdtempSync(join(tmpdir(),'cal-unreadable-'));try{mkdirSync(join(root,'private-subtree'));writeFileSync(join(root,'visible.ts'),'visible');writeFileSync(join(root,'vanished.ts'),'vanished');faults.directory=join(root,'private-subtree');faults.entry=join(root,'vanished.ts');
 const storage={getChunkCount:()=>0,getAllChunks:()=>[]};const p=new PipelineOrchestrator(storage,{}, {}, {}, {}, {});p.ingest=vi.fn(async(_source,text,_type,path)=>({...chunk('readable',text),path}));
 const a=await p.ingestDirectory(root);const b=await p.ingestProject(root);expect(a.skipped).toBeGreaterThanOrEqual(2);expect(b.skipped).toBeGreaterThanOrEqual(2);expect(p.ingest.mock.calls.map(a=>a[1])).toEqual(['visible','visible']);
 faults.directory=root;await expect(p.ingestDirectory(root)).rejects.toThrow();await expect(p.ingestProject(root)).rejects.toThrow();
 }finally{faults.directory=null;faults.entry=null;rmSync(root,{recursive:true,force:true});}});`,
 '+    if (isRoot) throw error;','+    if (!isRoot) throw error;','Deterministic filesystem-boundary errors in both walkers; not a real OS-permission test.');



const tasks=[];const reviews=[];
for(const c of cases){
  const draft=drafts.candidates.find(d=>d.id===c.id);if(!draft)throw new Error('Missing draft '+c.id);
  const occurrences=draft.goldPatch.content.split(c.needle).length-1;
  if(occurrences<1)throw new Error('Missing wrong-patch mutation for '+c.id+': '+c.needle);
  const wrongContent=draft.goldPatch.content.replace(c.needle,c.replacement);
  const parsed=validateTaskSuccessDiffContent(wrongContent,c.id+' wrong');if(parsed.errors.length)throw new Error(parsed.errors.join('\n'));
  if(!parsed.parsed)throw new Error('Invalid diff '+c.id);
  const wrongPatch={format:'git-unified-diff',content:wrongContent,sha256:sha(wrongContent),touchedFiles:parsed.parsed.files,hunks:parsed.parsed.hunks};
  const id='spacefolding-cal-'+c.id;
  tasks.push({schemaVersion:1,id,repository:{path:draft.repository.path,baseRevision:draft.repository.baseRevision},task:{text:c.text,contamination:{mentionsTouchedFiles:false,includesGoldPatch:false,includesJudgeEvidence:false}},
    goldPatch:draft.goldPatch,wrongPatch,judge:{kind:'vitest',policyId:'vitest-4.1.9-node-22.17.0-v1',tests:[{path:'regression.test.ts',content:c.witness,sha256:sha(c.witness)}]},
    hiddenEvidence:{goldPatch:true,wrongPatch:true,judge:true,touchedHunks:true},execution:{timeoutMs:20000,maxOutputBytes:65536,envAllowlist:['CI','TZ','NO_COLOR']},
    reproducibility:{source:'commit-derived',sourceRevision:draft.reproducibility.sourceRevision,generator:'spacefolding-calibration-curation-v1'}});
  reviews.push({candidateId:c.id,taskId:id,sourceRevision:draft.reproducibility.sourceRevision,baseRevision:draft.repository.baseRevision,
    taskKind:c.id==='D0018'||c.id==='D0020'?'bounded-api-implementation':'behavioral-change',measuredScope:c.scope,
    review:{method:'AI-assisted source/diff review and freshly authored hidden behavioral assertions',publicTestsCopied:false,promptReauthored:true,
      goldScope:'Full draft code patch retained; only the explicitly declared behavior is judged',
      history:'Fix objects and prior public tests exist in source history. Calibration only; future agent inputs must be source-only base snapshots without fix history or evaluator artifacts.'},
    wrongPatch:{rationale:'Deliberately incorrect partial implementation or boundary handling, distinct from gold and no-op',from:c.needle,to:c.replacement,replacedOccurrence:1},qualification:'not-run'});
}
parseTaskSuccessDataset({schemaVersion:1,tasks},'curated real calibration');
const output=root+'spacefolding-curated-'+version+'.json';
writeFileSync(output,JSON.stringify({schemaVersion:1,tasks},null,2)+'\n',{flag:'wx'});
const metadata={schemaVersion:1,kind:'calibration-curation-review',empiricalClaimMade:false,sourceDraftSha256:sha(raw),policy:'vitest-4.1.9-node-22.17.0-v1',
  notes:['Not holdout or agent-quality evidence','Hidden tests were authored from source/API review, not copied from historical public tests','Pinned runner dependencies are used, not an installation of each historical lockfile','Behavior scope is explicit; acceptance does not certify every hunk in a broad commit'],reviews,
  excluded:[{id:'D0024',reason:'Explicit timeout may equal dependency default; no distinguishing behavioral witness established'},{id:'D0031',reason:'Type-declaration-only change'},{id:'D0041',reason:'Description-only terminology change'},{id:'D0042',reason:'Test factory export rather than changed product behavior'},{id:'D0048',reason:'Unused helper removal'}]};
writeFileSync(root+'curation-review-'+version+'.json',JSON.stringify(metadata,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({output,tasks:tasks.length,qualified:0,qualificationExecuted:false}));
