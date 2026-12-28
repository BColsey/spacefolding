# Spacefolding Roadmap

**Updated** 2026-12-27 UTC

The goal is a tool that coding agents use. The project may still be in its research
phase, so the plan starts small: show the agent the code that Spacefolding finds,
then run two small trials before doing anything larger. If agents ignore the tool,
or if even perfect search results would not save enough, the project stops there.

This is the sole authority for project priorities, implementation order, future
experiments, and release gates. Update this document instead of creating another
roadmap, handoff, next-steps file, or dated implementation plan. Measurements
live under `benchmarks/`; the ones this page used to hold are in the
[engineering log](../benchmarks/ENGINEERING-LOG.md). Older plans remain
available through Git history.

## What comes next

| Step | Outcome | Size | Status |
| --- | --- | --- | --- |
| [1](#1-correct-the-published-results) | Public pages state only results that still hold | M, mostly documents | Ready |
| [2](#2-get-code-to-the-agent) | An agent gets the right code in a short reply, from an install that works | L | Ready |
| [3](#3-first-trial-do-agents-use-it) | We know whether agents call the tool. **Can end the project** | 6 agent runs, then 60 to 90 | After step 2. Needs approval to run |
| [4](#4-second-trial-could-it-pay-off) | We know whether perfect search results would pay off. **Can end the project** | 120 agent runs | After step 3. Needs approval to run |
| [5](#5-make-the-index-trustworthy) | Every answer is complete, current and about the open project | L | After step 4 |
| [6](#6-find-what-the-request-names) | Named files, symbols, errors and settings are found | M | After step 5 |
| [7](#7-choose-the-default-model) | The default model is chosen by a rule fixed in advance | M | After step 6 |
| [8](#8-third-trial-does-it-pay-off) | We know whether the tool makes finding code cheaper. **Can end the project** | 60 to 240 agent runs, or up to 360 if the model or CLI version is gone | After step 7. Needs approval to run |
| [9](#9-first-release) | A stranger can install it and it stays current | M | After step 7. Needs step 8 only for claims about better results |
| [Any time](#any-time-delete-what-nothing-uses) | About 13,400 fewer lines to maintain | L | The first deletion is ready. The rest need the owner's approval |

Size M changes a few files, L several modules. An agent run is one agent session
on one task. Steps 1 and 2 can run side by side. Steps 1 to 4 are the research
phase. The owner has [three open decisions](#decisions-for-the-owner), one of them
before step 3, and also approves the deletions and the release.

## Why this order

No trial has measured a coding agent with this tool, so nothing yet shows that it
helps. Steps 3 and 4 ask the first two questions that could end the project, and they
need only step 2: the indexes are built in advance and nothing is edited, so the
repairs in steps 5 to 7 would not change the answers.

A review of commit `05645f0` on 26 and 27 December 2026 found these problems.

| Problem | What was measured | Step |
| --- | --- | --- |
| Agents receive no code | In Claude Code 2.1.358, `get_context_for_task` and the default `retrieve_context` gave the model 0 of 91 lines of the file it needed. The client shows `structuredContent` and drops the text beside it | 2 |
| Large projects lose files | The default limit of 10,000 chunks (stored pieces of files) dropped 5,186 of 8,006 files in VS Code and 7,080 of 8,897 in Kubernetes. The output said "0 skipped" | 2 |
| Installs fail | No plugin install command in the guides works, and the Docker setup restarts in a loop on a fresh Linux clone | 2, 9 |
| A partial index counts as finished | An index stopped at 701 of 5,227 files was reported as ready and never completed | 5 |
| Changes from Git, the shell and editors are missed | Only the plugin's edit hook or a separate `watch` process updates the index. After three months of Kubernetes commits, 31 of 177 returned chunks no longer matched the disk, and no reply said so | 5 |
| The first answer waits for the model | On a 446-file project there was no answer after 60 seconds | 5 |
| Exact requests miss | When a request named a file, the reply lacked that file in 47 of 240 cases | 6 |
| Some published results no longer hold | Listed in step 1 | 1 |

These parts are sound and should stay as they are:

- A file's stored text is replaced in one transaction. The database survived
  `kill -9`, a full disk and several writers at once.
- The source in a reply never exceeded its token limit, and the same request
  gives the same reply.
- Without a model, the 4,035 files of Superset index in about 20 seconds.
- The HTTP access checks and the list of allowed ingest folders held up.
- All 1,506 tests passed at `05645f0`, and no dependency has a known vulnerability.

The figures come from one shared Linux server with an older processor, so trust
counts and ratios more than seconds. *Prototype* marks a figure from an unmerged
trial patch. The patches apply to `05645f0` one at a time and are kept locally in
`data/roadmap-prototypes/`, which Git ignores.

## 1. Correct the published results

Honest evaluation is this project's main strength, and several public pages no
longer meet that standard. This step changes no product behaviour.

| Page | Problem | Change |
| --- | --- | --- |
| `CLAIMS.md`, `benchmarks/FROZEN-CLAIM.md` | In June 2026 the structural, vector and text results all passed through a keyword reranker that has been off by default since 4 December. Text search lost the most. On the current build it puts a target file first on 70 of 100 Django tasks and 45 of 100 TypeScript tasks. The published structural figures are 40 and 35 | Change both verdicts to `inconclusive`, call the page historical and drop the promised GPU rerun |
| `benchmarks/FROZEN-CLAIM.md`, Rust column | The chunk limit had cut the index to 2,402 of 6,279 files | Withdraw the column |
| `benchmarks/GREP-HEADTOHEAD.md` | A fixed ripgrep script stood in for an agent. In three of the six rows it searched every file while the index had lost 25 to 93% of them | Withdraw the page |
| `benchmarks/COMPRESSION-CLAIM.md` | The recorded commands imply that the three failing Rust cells compare indexes of different sizes, for the same reason | Mark them as not comparable. Flag the 500-token rows in `CHUNK-SIZE-FINDINGS.md` for a rerun too |
| `README.md` | The 139 of 180 comparison uses questions that already name the symbol. One ripgrep search finds 58 of 60 on Django, where the README shows 53 | Remove the section. List the six indexed languages, where the index is stored, how to remove it and when ripgrep is enough |
| `docs/configuration.md` | The recommended GPU model is licensed CC-BY-NC-4.0, its card says "for research purposes only", and it runs Python code from a second publisher. The default model reads only the first 512 tokens of a chunk | State all of this |
| `SECURITY.md` | Network and file access are described as they used to be | Describe the token rule, open access on loopback, the ingest limits and remote model code. After step 2, explain how to clear an index that picked up ignored files |

Also correct the sentences that repeat the ranking claim in the README's GPU
section, `DESIGN.md`, `docs/index.md`, `docs/concepts/`, ADR-001,
`.github/workflows/ci.yml`, `src/core/query-planner.ts` and, under `benchmarks/`,
`ACCEPTANCE.md`, `CHUNK-SIZE-FINDINGS.md`, `COMMIT-DERIVED-FINDINGS.md`,
`GPU-REPRODUCTION.md` and `MODEL-VERIFICATION.md`.

**Done when** `npm run claims:check` passes, every statement that structural
search beats text search names the June 2026 build and its reranker, and every
remaining headline names its commit, corpus revision and index size.

**After step 7**, when the ranking has settled, commit the task lists, pin the
corpus commits, add `--max-chunks` to every recipe and rerun one table in the
`none` mode from step 2: text, structural, BM25F and ripgrep on complete indexes
of Django, TypeScript, Rust, Kubernetes and the 10,000-file Kibana sample. It
replaces the withdrawn ones.

## 2. Get code to the agent

Do items 1 and 2 first. Until they are done, no tool's default reply shows code in
Claude Code. Use `retrieve_context` with `format: pack` and a `maxTokens` of about
8,000, because longer packs are replaced by a file path. The last tool that did show
code, `get_relevant_memory`, was removed with stored notes on 27 December 2026.

1. **Return text only.** Remove `structuredContent` and the `sf://` links from
   `retrieve_context` and `get_context_for_task`. The server cannot open those
   links. Without them, all 91 lines reached the model. Files:
   `src/mcp/server.ts`, `tests/mcp-ux.test.ts`, `scripts/smoke-package.sh`,
   `docs/reference/mcp-tools.md`.
2. **Keep the default reply under 8,000 characters, in the same change.** Make
   Markdown the default for both tools: the ranked files, then code for the best
   one or two, cut to fit. Return more only when `maxTokens` is set. Without a
   cap, default replies have a median of 33,000 to 58,000 characters, and Claude
   Code replaces anything over 50,000 with a file path. On 120 Go requests a list
   of ten files named a changed file 95 times and the full reply 84 times. Print
   no line numbers before step 6: the stored ones are wrong for 83 to 96% of
   symbols in files that were split.
3. **Remove the `explain` and `score` options**, also from `CLAUDE.md` and the
   guides. On 1,830 chunks `explain` returned about 171,000 tokens. On 6,926 it
   had not answered after 50 seconds. In `CLAUDE.md` also drop the old tool names,
   which Claude Code cannot call, and the shared `DB_PATH`.
4. **Tell the agent when to use the tool.** Send `instructions` of at most 512
   characters: what is indexed, which questions it suits, including "which files
   does this issue touch?", and when plain search is better. Claude Code passes
   this text to the model.
5. **Make the plugin install from a checkout.** Add
   `.claude-plugin/marketplace.json` and `plugin/.mcp.json`, and start the server
   and hooks with `node ${CLAUDE_PLUGIN_ROOT}/../dist/main.js`. No shipped or
   generated file may start `npx`, which stalls each hook for over a minute when
   offline. `init` writes the `--local` form with the full path of the current
   Node, keeps existing `env` settings and stops if an existing `.mcp.json` does
   not parse. Document only commands that work, and say that Node must be the
   major version that ran `npm ci`.
6. **Follow `.gitignore` in the CLI, the MCP tool, the hooks and `watch`**, read
   from the Git root. A folder the caller names is indexed even if Git ignores it.
   Always leave out private keys and `.env` files, but keep `.env.example`. Leave out
   files that are not text, too: `ingest <folder>` stores PDFs and shared libraries
   today, and it crashes on a folder with 130,000 files.
7. **Stop dropping files at 10,000 chunks.** Raise the default to 100,000 in
   `src/core/chunk-limit.ts`; VS Code needs 20,937. Step 5 removes the limit.
   Raise the five cache limits near line 1230 of `src/core/retriever.ts` too: the
   default query on VS Code fell from 4.4 to 1.6 seconds with the same answers
   (*prototype*).
8. **Add `EMBEDDING_PROVIDER=none`**: today's ranker without vectors or a
   download. Reject unknown values, which today silently select the default model.
   The trials use this mode.

**Done when**

- with `ANTHROPIC_BASE_URL` pointing at a local stand-in, the request Claude Code
  sends after each tool call contains a known function body
- on 12 requests each for Django, Superset and Spring, every default reply
  contains code and none exceeds 8,000 characters
- in an empty home folder, the documented commands install the plugin from a
  checkout and return code from another project
- ingesting a folder that Git does not ignore stores no file that
  `git check-ignore` reports
- indexing VS Code at `4b509f7` keeps all 8,006 selected files

## 3. First trial: do agents use it?

**Question.** Does an agent use the tool when nothing makes it?

**Tasks.** 30 public issues from SWE-bench-Live/MultiLang, one per repository, in
TypeScript, JavaScript, Go, Rust or Java. Each repository has at least 100 code
files and is new to this project. Each fix changes one to three source files that
the issue does not name. The agent names up to five files that must change and
edits nothing. The real patch is the answer key.

**Arms.** Claude Code alone, and Claude Code with the plugin minus its hooks,
which step 5 deletes. One run per task and arm: 60 runs, at most 90.

**Setup.** Use `claude plugin eval` with one pinned model, one pinned CLI version
and `--runs 1 --mocks off --scaffold --keep-temp --no-publish`. Grant the plugin's
tools with `--allow-tools`, and allow each case 60 turns and 30 minutes. With the
defaults the real server never starts and each case runs three times.

- Every task must be newer than the model's stated knowledge cutoff. The newest
  is from July 2026, so Claude Sonnet 5 (January 2026) qualifies. Sonnet 5.6 and
  Opus 5.6 (October 2026) do not.
- In the trial plugin's `.mcp.json` set `EMBEDDING_PROVIDER=none` and
  `DB_PATH=${EVAL_DB}`, and give each case its index path as `EVAL_DB`. Settings from
  the shell do not reach the server, and a case may set only `EVAL_` variables.
  Build each index beforehand, outside the checkout.
- Mark the check for tool use `with-only`, or it counts in both arms.
- Rehearse the whole suite against a local stand-in for the model API first. The
  reply text must reach the model in every plugin run.
- Keep the traces, because token counts exist nowhere else. Publish task IDs and
  results, not the source code inside the traces.
- First run three tasks outside the 30 in both arms (six runs) to see how much one
  run consumes.
- A run stopped by a usage limit scores 0 without being graded, and the suite does
  not mark itself partial. Repeat such runs. They do not show that the agent ignored
  the tool.

| Result | Decision |
| --- | --- |
| At least 15 of the 30 plugin runs call `get_context_for_task` or `retrieve_context` | Go on to step 4 |
| Fewer than 15 | Improve the instructions without ordering the call, load `get_context_for_task` at start (`anthropic/alwaysLoad`) and repeat the 30 plugin runs once |
| Fewer than 15 again | Stop, and publish the result |
| Also, tokens weighted as in step 4 are at least 25% higher with the plugin and the 95% interval is above zero | Shrink the reply before going on |

The trial covers one model, one client and one kind of request. It cannot show a
modest saving or better patches.

## 4. Second trial: could it pay off?

**Question.** If the search results were perfect, would they save enough to
matter?

**Tasks.** 60 issues chosen by the rules in step 3 and not used there. Only about
80 repositories qualify, so allow up to two issues per repository and compute the
intervals by repository. Adjust the number before the first run if the spread in
cost from step 3 calls for it. Keep these tasks out of all work on steps 5 to 7.

**Arms.** Claude Code alone, and Claude Code with perfect results: the same tool
and reply format, with fixed replies (the eval's mock files) that put the right
files first. That makes 120 runs. Use the setup of step 3 without `--mocks off`,
which ignores the mock files. Put the instruction to call the tool in the trial
plugin, because both arms share the prompt. Repeat runs stopped by a usage limit here too.
They are not failures.

**Measure.** Tokens per run weighted by price (uncached input 1, cache write 1.25,
cache read 0.1, output 5), compared task by task as a log ratio. Include failures
and timeouts. Charge the opening prompt at one rate, because the arms share a
cache. Do not use the existing promotion gate, which can score an arm of equal
cost as 20% dearer.

| Result | Decision |
| --- | --- |
| The 95% interval rules out a 15% saving | Stop retrieval work and publish the result |
| Anything else | Go on to step 5 |

In simulation this rule stops the project in 51 to 85% of trials when perfect
results save nothing, and in 2 to 3% when they save 15%.

The tasks ask where to change code, not how. In public agent runs, finding the
right file is only about 8 to 13% of the cost of fixing an issue, so a trial of
this size could not detect a saving on whole fixes.

## 5. Make the index trustworthy

1. **Store text and symbols for every file first, and embed afterwards.** On the
   446-file project the first answer then took 5 to 9 seconds (*prototype*).
2. **Check the disk before each answer.** Keep a small record per file (times,
   size, inode), written only after the file is fully stored, and update any file
   whose record differs. This builds a missing index, finishes an interrupted one
   and catches branch switches, shell edits, renames and deletions. A reply waits
   at most 20 seconds, leaves out files still to be read and says how many are
   searchable. The check added 0.1 seconds on Django and 0.4 on Kubernetes
   (*prototype*).
3. **Then delete the three hooks**, and the text about them in `plugin/README.md`
   and the plugin's skill. After the agent changes directory, the edit hook writes
   to a second database or refuses the edit.
4. **Answer only from the open project.** Today a shared database returns another
   project's files, and notes that an earlier build saved.
5. **Move the index out of the project**, where Git can commit or clean it, into the
   user's data folder (`~/.local/share/spacefolding` on Linux), readable only by that
   user.
6. **Index everything Git does not ignore**, new files included. In a Git project,
   let `.gitignore` decide about `data`, `build`, `out`, `target` and `coverage`.
   Those names hide 1,075 tracked source files in eight large repositories. Skip
   linked worktrees. Report the files left out, by reason and language, but not in
   `skipped`: while that count is above 0, deleted files stay in the index.
7. **Rebuild after an upgrade.** Put a format number in both the stored file hash
   and the record from item 2. Without both, changes to splitting never reach
   unchanged files.
8. **Let parallel calls share one update.** On a new project 10 of 15 parallel
   first calls failed.
9. **Repair missing vectors.** After each pass, embed every chunk that has no
   vector from the current model. Until then, search with the vectors that model
   made instead of turning vector search off, and never use another model's.
10. **Remove the chunk limit.** Move the 20,000-file check from the session-start
    hook into the server, with a message that explains how to index a subfolder.

The *prototype* of items 2, 4 and 9 and of removing the limit changes seven source
files. It fails 22 existing tests that expect the old behaviour. Review them one
by one: at least one protects against treating an unreadable ignore file as
deleted files.

**Done when** one script stops the first index partway, switches branch, edits,
renames, adds and deletes files through the shell, changes directory and shares a
database between two projects. After each step every returned line exists on disk.
The final index equals a fresh one with no vector missing, and other projects are
unchanged. An index from the previous build is rebuilt, and 15 parallel first calls
succeed. After `init` and one session, `git status` shows at most `.mcp.json`.

## 6. Find what the request names

1. **Test the default ranker first.** The blocking CI gate runs a different one.
   Seven of nine deliberate breaks passed it. A 49-line test on the frozen corpus
   catches eight of the nine in about five seconds (*prototype*).
2. **Let exact evidence outrank similarity.** A named path, a symbol or copied
   error text should decide the ranking. Files: `src/core/retriever.ts`,
   `src/core/query-planner.ts`, `src/storage/repository.ts`,
   `src/types/index.ts`.

   | Request, and what the reply must show | Today | *Prototype* |
   | --- | ---: | ---: |
   | Names a file: that file | 193 of 240 | 240 of 240 |
   | "Where is NAME in PATH": the definition | 150 of 240 | 240 of 240 |
   | Stack trace: the failing function | 34 of 160 | 152 of 160 |
   | Error text quoted in a sentence: its line | 96 of 240 | 227 of 240 |

   These use the default model on parts of Spring, Kubernetes, Rust and VS Code
   (659 to 1,063 chunks each). On 300 commit subjects the prototype gained the
   right first file on 11 and lost it on 4. All 1,506 tests pass with it.
3. **Record constants as symbols**, so a request about a setting finds its
   definition.
4. **Store the first and last file line of each chunk.** Then show paths and line
   ranges in replies, including for files that did not fit.
5. **Keep non-Latin letters in keyword search.** Eight of ten test requests then
   put the right file first, up from one (*prototype*).
6. **Say when there is no answer.** Add one line if a named file is not indexed or
   nothing matches well. Do not shorten the reply.

**Done when** fresh samples of the same size from four other repositories reach
235, 235, 145 and 215 for the four rows above, commit subjects lose nothing
overall, and every printed line range opens the lines it names.

## 7. Choose the default model

The current default, `bge-small`, helps some requests and hurts others. Over 1,592
tasks in 25 repositories it did not change how often the right file came first
(−0.1 points, 95% interval −2.1 to +1.9). It gained 7.6 points on short questions
about behaviour and lost 3.7 on commit text. It takes seconds of processor time
per chunk, and its runtime is about 730 of the 780 MB install.

A 16 MB static code model, `minishlab/blink-code-16M-int8`, put the right file
first 3.5 points more often than the default (1.6 to 5.5) for a few milliseconds
per chunk (*prototype*). It is one month old, so test it before switching.

**Test.** Compare (A) today's model, (B) the static model and (C) no vectors, on
one index per repository with the same limits. Score three request types
separately: about 325 change requests, 465 behaviour questions from at least ten
repositories the review did not use, and 150 new name lookups. Include one index
above 10,000 chunks. Measure 1 divided by the rank of the first correct source
file, and how often a correct file is in the default reply. Do not tune ranking
weights on these tasks.

An arm passes if it is less than 5 points (of 100) worse than A on both measures
for all three request types, even at the lower end of the 95% interval.

| Result | Default |
| --- | --- |
| B passes, and C fails or is clearly worse than B on questions (95% interval) | B |
| C passes, and B fails or is not clearly better than C on questions | C, because it is cheapest |
| Neither passes | A, embedding in the background |

If B or C wins, make the model runtime an optional dependency.

## 8. Third trial: does it pay off?

Run Claude Code with the plugin on the 60 tasks of step 4, with the same model,
CLI version and measure: 60 runs. If that model or version is gone, run all three
arms again.

**Guard.** The share of changed files the agent names. The interval must rule out
a loss of 15 points. Also report how many runs called the tool, the elapsed time
and the cost of building the index.

| Result against Claude Code alone (take the first row that fits) | Decision |
| --- | --- |
| The plugin passes: its whole interval is a saving, the estimate is at least 15% and the guard holds | Continue, and claim only that it helps to find code |
| Perfect results pass the same test and the plugin falls short | Fix use, ranking or the reply, whichever the runs show, and retest the plugin on tasks from another set |
| Anything else | Run all three arms on the same tasks again and judge the average of both runs |

Allow one extra round, a retest or a repeat. After it, anything but a pass means
stop.

A trial with hidden tests, and the gated
[temporal-validity experiment](reference/validity-aware-context.md), come only
after a pass. Building that experiment into the product would need its own
reviewed design: off by default, additive storage, explicit invalidation and a
switch that restores today's results.

## 9. First release

Publishing is the owner's decision. The tool is ready for it when:

- steps 2, 5 and 7 are done, and a script with an empty home folder completes
  every documented command and retrieves code from another project
- it requires Node 22 and uses `better-sqlite3` 13.2 or later, which ships
  ready-made binaries and needs no install script. Node 20 has been out of
  support since April 2026. Check first that it loads `sqlite-vec`
- `npm run smoke:package` passes on Linux, macOS and Windows with Node 22, 24 and
  26. Until then, say it is tested on Linux only
- the README opens with what it does, a sample reply, when ripgrep is enough and
  how to install it in your own project, and says that better agent results are
  unproven until step 8 shows them
- Docker works from a fresh clone, or is no longer offered as a setup route. A
  container cannot follow an agent that runs on the host
- a contact for licensing and security is published, and the shipped packages
  have been checked for advisories and licences

Publish the npm package and the plugin marketplace together. A plugin installed
from GitHub is copied without the rest of the repository, so ship the built server
and its `package.json` inside it, and test that install before announcing it.

## Any time: delete what nothing uses

In a trial copy these cuts left the blocking gate's numbers unchanged. Every row
after the first changes a command, tool or setting, so the owner approves those
first.

| Remove | Net lines |
| --- | ---: |
| Retired benchmarks, their result pages and `ralph.sh` (listed below) | 9,679 |
| Both syntax-tree chunkers and unused types. The `symbols` command uses the index's extractor instead | 838 |
| The hot, warm and cold scorer, the router, the dependency analyser and the graph strategy. No retrieval result changed. Also removes the `score`, `explain` and `graph` commands and four unadvertised tools. Add the test from step 6 first | 2,228 |
| `ingest_project`, `ingest_directory` and `iterative_retrieve`, which duplicate advertised tools | about 280 |
| The local compressor. LLMLingua moves to `benchmarks/` | 239 |
| The SSE server mode, which the MCP specification has deprecated | 107 |

- **First row.** `ralph.sh` and, in `benchmarks/`: `harm-*.ts`,
  `legitimacy-eval.ts`, `ablation.ts`, `analyze-chunk-sweep.ts`,
  `compression-comparison.ts`, `published-pipeline.ts`, `generate-tasks.ts`,
  `dataset-large.json`, `run-ast-sweep.sh`, `run-chunk-sweep.sh`,
  `run-model-comparison.sh`, and the six pages that `docs/index.md` lists as
  historical snapshots. Delete `tests/benchmark-generate-tasks.test.ts` and trim
  the nine matching tests from `tests/benchmark-secondary-cli.test.ts`. Correct the
  commands in `CHUNK-SIZE-FINDINGS.md`, `GPU-REPRODUCTION.md` and
  `MODEL-VERIFICATION.md`.
- **Move first.** The tests for bearer tokens and remote binding run only through the
  SSE mode, and three tests for ingest folders call only the old tool names. Two
  tasks of the informational CI job name deleted files, so point that job at the
  frozen corpus.
- **Keep.** The `routing_history`, `compression_cache` and `dependencies` tables,
  the version 6 export format, `src/security/http-policy.ts`,
  `benchmarks/validity-aware/`, `HARM-FINDINGS.md` and `CHUNK-SIZE-FINDINGS.md`.

## Decisions for the owner

Decided on 27 December 2026:

- **The goal is a tool.** It may still be in its research phase, so the plan treats
  it that way until step 4 says to go on.
- **Stored notes are not a feature.** `get_relevant_memory`, `ingest_context` and
  the `item` mode of `ingest` are removed. Spacefolding indexes files only.

Still open:

| Decision | Recommendation | Needed before |
| --- | --- | --- |
| May the trials run, on the signed-in Claude plan or on an API key? One run is one Claude Code session working alone on one task. Six runs come first, then 60 to 90 for step 3, 120 for step 4 and 60 to 240 for step 8, or up to 360 if the model or CLI version is gone by then | Yes to the six, on the signed-in plan. They show how much of its usage limits one run takes. Then decide on steps 3 and 4. [One evaluation](https://dikrana.dev/blog/code-context-benchmarks-cant-tell/) of similar file-finding tasks reports $85 for 214 runs, about $0.40 each | Steps 3, 4 and 8 |
| What saving on finding code would justify the tool? | 15%. This is a choice, not a measurement. It equals about 1 to 2% of the cost of fixing a whole issue | Step 4 |
| Does a release wait for step 8? | No. Only claims about better results do | Step 9 |

## Not doing

- **Plain text search as the default.** It gains 14.0 points on commit text but
  loses 24.9 on name lookups and 10.0 on questions.
- **`EMBEDDING_PROVIDER=deterministic` as the default.** It selects a different
  ranker, 8.5 points better than today's default on name lookups but 12.9 worse on
  questions.
- **A file watcher inside the server.** It needed 281 to 881 MB per server on
  large projects and still returned old lines just after a branch switch.
- **Longer replies, or a higher client limit.** In a cost model of public agent
  runs, carrying a long reply costs more than finding the file could save.
- **Another trial of a model that edits in one attempt**, on the 21 practice tasks
  from this repository. Text and structural search never differed by more than one
  task there.
- **GPU, compression and reranker sweeps, graph expansion, or more excerpt
  tuning** before step 8.
- **Competing on general code search, or turning the benchmarks into a product.**
  Established free tools already cover both.
- **Stored notes or session memory.** With the default model, searches missed 3 of 16
  saved notes beside 659 chunks of code and 5 of 16 beside 3,271. Without a model they
  found 1 of 10 beside Django's code and none beside Superset's. Coding agents now
  keep their own memory.
- **Graph platforms, cluster serving, enterprise policy or any other new
  capability**, until an agent trial shows that it helps.

## Rules for every change

Run the build, both type checks and the related tests. Run the full suite for
shared retrieval, storage or evaluation code. `npm test` runs only on Node
`22.17.0` (`.nvmrc`).

```sh
npm run build
npm run lint
npm run lint:benchmarks
npm run claims:check
npm test
```

- **Documentation-only changes** need just a link check, `git diff --check` and,
  when a claim changes, `npm run claims:check`.
- **Ranking changes** also pass the frozen non-regression gate and, once it
  exists, the default-ranker test from step 6. Compare before and after on real
  repositories with the default model. The gate guards stability and does not show
  that a ranking is better. Change its baseline only in its own commit, with the
  old and new numbers. Commands are in the
  [benchmark guide](howto/run-benchmarks.md).
- **Storage changes** start with a backup of the index and keep a way to rebuild
  it. Never treat an unreadable folder or ignore file as deleted files. Updating
  one project must not change another project's files.
- **Results** name their metric, denominator, commit, corpus revision, model and
  index size. Keep their inputs and per-task outcomes in durable storage, not only
  in `/tmp`, with a note of who ran them and when. Without these a result is
  historical.
- **Experiments** stay off by default and can be removed without losing user data.
  They fix their tasks, prompts, permissions, limits, sample size and decision
  rule before anyone sees a result, and use no task that helped to build what they
  test. Misses, failures and timeouts stay in the denominator, and "inconclusive"
  is a valid outcome.
- **Claims** about better or cheaper work need agent runs. File ranking and source
  coverage are diagnostics. A scripted search is not an agent.
- **Answer keys**, later Git history and hidden tests stay away from the agent.
  Executable tasks follow the
  [task-success contract](reference/task-success-contract.md).
- Keep changes small and reversible, and never edit a user's checkout to repair a
  benchmark. New production dependencies, public API changes and destructive Git
  operations need the owner's review first, unless a numbered step names them.
