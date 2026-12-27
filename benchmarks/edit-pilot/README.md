# Local editing pilot

This is a calibration experiment on the 21 reviewed [Spacefolding tasks](../task-success/calibration/qualification-v2).
It asks whether a small, offline code model can apply a change that passes
the retained tests after seeing one context pack. It exercises the path
from selection to a tested edit. The tasks have already informed development.
A win here cannot justify a release claim or a change to retrieval defaults.

Only the leading-lines control produced a passing change in the
[literal trial](#literal-edit-results). [Numbering the same source](#numbered-edit-results)
produced no passes. The [location check](#where-did-the-edits-land) distinguishes
edits to a reviewed file from edits to the lines the reviewer changed.

## Protocol fixed before inference

Start each task at its recorded pre-fix Git revision. Read regular blobs
under `src/` with replacement objects and lazy fetching disabled. Only the
public task projection from [context arms](../context-arms/index.ts) and
the selected path and source text go to inference. Strip the task ID too.
Keep the hidden tests, patch contents, target files, revisions, ranking
diagnostics and arm labels in the evaluator. Use a separate index for each
base, with identical-text embedding reuse within a run.

Use local BGE small, focused top ten retrieval and the deterministic
compressor from [pack coverage](../pack-coverage.ts). Give every arm 1,024
estimated source tokens and at most 2,048 actual input tokens including
instructions and paths. A request over the latter cap is a miss. No clipping,
tools, self-search, follow-up reads, retries or examples from these tasks.

| Condition | Selection |
| --- | --- |
| `empty` | Public task only |
| `text` | Product text retrieval and normal packing |
| `structural` | Product structural retrieval and normal packing |
| `files` | Buy complete files in structural candidate order, skipping those that do not fit |
| `prefix` | Keep selected whole chunks. Give each compressed chunk's allowance to its first complete lines |
| `reversed` | Reverse the order of the structural pack, preserving its exact input token count. Record unchanged prompts |
| `window` | Apply the existing line scorer to the first structural file with the full allowance, bypassing chunk boundaries |

The last condition tests within-file depth on the same ranking. It is an
experiment for this repository. [The Recall Trap](https://arxiv.org/abs/2608.14838)
found that file diversity could trade off against repair success, with the
direction dependent on retrieval method. [Skip the Compressor](https://arxiv.org/abs/2610.21073)
motivates the complete-file control. Neither result predicts which condition
will win here.

The existing dry-run library screens externally supplied text for patch
fragments. That rule remains in force there. This adapter derives context
directly from base blobs. It verifies packed chunks against that index,
including imports repeated by the splitter, and excerpts against contiguous
indexed lines. Common source lines may occur in both original and edited code.
Filtering them using the answer would make selection depend on the fix.

Run all 147 requests in the order obtained by sorting the SHA-256 of the
canonical JSON array `[127, taskId, arm]`. Reset the context between calls.
Use [Qwen2.5-Coder-7B-Instruct Q4_K_M](https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct-GGUF/tree/13fb94bfda8c8cf22497dc57b78f391a9acb426a)
with `llama-cpp-python==0.3.38` on CPU, 16 threads, greedy decoding,
seed 127, one call per pair, a 512-token output cap and a 360-second alarm.
[The adapter](infer.py) pins the model hash, chat frame and JSON grammar.
Count input with that model's tokenizer before the run and verify it against
generation. Save output usage, duration and response for each request.
There is no provider invoice. Local computation and indexing still cost time.

## Decision rules

1. Require all five controls for each task to reproduce the archived
   outcomes, test counts and event digests in isolated containers. Require
   one runner fingerprint across the experiment. Abort on control drift.
2. Accept one to six non-overlapping literal replacements in existing
   `src/*.ts` files, including nested paths. Each nonempty match must occur
   exactly once in the original file. Reject the entire patch on any error.
   Apply no whitespace repair, fuzzy matching or model-generated commands.
3. Run an applicable patch once in a fresh container. Count a success only
   for a valid passing result with the same test events and counts as the
   passing controls. Preserve no edits, invalid edits, incomplete responses,
   failures, timeouts, infrastructure errors and empty packs in the denominator.
   Flag edits to files outside the reference change separately. Passing a
   small regression suite does not establish general correctness.
4. Compare each condition to structural retrieval on the same 21 tasks.
   Report successes, paired gains and losses, applicability, input/output
   usage, elapsed time, unfilled packs and non-reference file edits.
   Record index construction separately. Do not pool tasks across arms
   or claim statistical superiority. No holdout is part of this protocol.

The judge container runs unprivileged with a read-only root, no host
directory mounts, no external network, bounded memory, CPU, processes,
scratch space and runtime. It receives only the source snapshot, one judge
and a control or candidate change. The model never runs in this container.
These checks limit risk for a local calibration run. The candidate shares
the guest with the judge, so the protocol cannot certify adversarial code
or guarantee a tamper-proof score. Use only the reviewed image on a
dedicated Docker host you trust. There is no host execution fallback.

## Literal edit results

On December 23, 2026, the leading-lines control produced the only passing
change in the seven original conditions. Structural and text retrieval each
produced 11 applicable edits. In each condition seven touched a file outside
the reviewed change and all 11 failed tests. Giving the editor known
locations removed the extra-file edits, but all 11 applicable changes in
that separate control also failed. Nine failed tests and two failed to load.
These results give little information about the relative merits of ranking
methods. They give a reason to check the editor before comparing rankings.

Every row includes the same 21 tasks. **Same** counts prompts identical to
structural retrieval. **Outside** counts applicable changes touching at least
one file outside the reference patch. That flag alone cannot establish that
the file was irrelevant. **Gain/loss** counts paired test passes relative to
structural. The last row uses privileged selection and has its own run.

| Selection | Empty | Same | Applied | Outside | Passed | Gain/loss |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Task alone | 21 | 0 | 0 | 0 | 0 | 0/0 |
| Text | 0 | 4 | 11 | 7 | 0 | 0/0 |
| Structural | 0 | 21 | 11 | 7 | 0 | 0/0 |
| Whole files | 13 | 1 | 6 | 5 | 0 | 0/0 |
| Leading lines | 0 | 1 | 11 | 6 | 1 | 1/0 |
| Reversed | 0 | 1 | 9 | 5 | 0 | 0/0 |
| First file window | 0 | 1 | 10 | 5 | 0 | 0/0 |
| Known locations | 0 | 0 | 11 | 0 | 0 | 0/0 |

These are totals across the 21 attempts in each row. Token counts use the
editor's tokenizer. **Known output** excludes timed-out completions whose usage
was unavailable. Times are elapsed seconds summed over calls on a shared CPU.
Other work overlapped, so timing and deadline misses can depend on load.
No model request or candidate test was retried.

| Selection | Input | Known output | Timeouts | Inference s | Candidate tests s |
| --- | ---: | ---: | ---: | ---: | ---: |
| Task alone | 3,757 | 1,170 | 0 | 876.7 | 0.0 |
| Text | 24,339 | 1,923 | 2 | 3,176.7 | 31.2 |
| Structural | 24,781 | 1,913 | 0 | 2,138.8 | 34.6 |
| Whole files | 9,238 | 1,578 | 0 | 1,295.8 | 16.5 |
| Leading lines | 24,464 | 917 | 1 | 2,009.4 | 32.0 |
| Reversed | 24,781 | 1,919 | 0 | 2,280.2 | 27.5 |
| First file window | 24,530 | 1,273 | 1 | 2,106.4 | 31.4 |
| Known locations | 25,115 | 2,617 | 0 | 1,888.8 | 34.9 |

The original materialization built 21 indexes with 1,742 stored vectors in
49.9 seconds, reusing embeddings of identical text. Text and structural
retrieval took 0.29 and 1.41 seconds in total. Each scoring run reproduced
105 controls before testing any candidates, taking 289.1 and 404.4 seconds
for controls, respectively. Model loading took roughly 0.7 seconds per run.
These figures exclude installation, downloads and evaluator setup.

### Run identity

The primary requests have SHA-256
`5d29b85d384715e827530fa71d853ce4806a51a16d2d6cdd713c6a3aa1f2edc8`.
Preparation used `b6c5e0c`. The scorer at `325dcd6` added the parser, receipt
checks and scoring code. It regenerated the exact request bytes, with
unchanged product build, inference adapter and lockfile. The known-location
control used `a9b83f7`. Both used the same container image and runner
fingerprint `f62df7d76199dea02c0506c6a1fbf32369c9163607fd6ae1203fbb490a0d9b82`.
All prompts, usage records, controls and passing test identities were checked
again from the private receipts. The aggregates here are exploratory.

## Reproduce locally

Use a full clone with the reviewed commits, Node 22.17.0, Linux with cgroup
v2, a local Docker daemon at `/var/run/docker.sock`, and a cached local
BGE model. Budget several CPU hours for inference and five to ten minutes
for the isolated checks. Build and fetch models before going offline.
The Python environment is disposable and separate from product dependencies.
These commands start a **new** run with the current judge. Use the commits
above in separate full clones for historical comparisons. Keep their lockfiles,
images, inputs and outputs separate from new runs.

```bash
set -euo pipefail
umask 077
npm ci
npm run build
node dist/main.js download-model
work="$(mktemp -d /tmp/spacefolding-model-XXXXXX)"
python3.12 -m venv "$work/venv"
python="$work/venv/bin/python"
CMAKE_BUILD_PARALLEL_LEVEL=8 \
  CMAKE_ARGS="-DGGML_NATIVE=ON -DGGML_OPENMP=ON -DGGML_CUDA=OFF -DGGML_BLAS=OFF" \
  "$python" -m pip install -r benchmarks/edit-pilot/requirements.txt
revision=13fb94bfda8c8cf22497dc57b78f391a9acb426a
model=qwen2.5-coder-7b-instruct-q4_k_m.gguf
curl -fL "https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct-GGUF/resolve/$revision/$model" -o "$work/$model"
docker build --iidfile "$work/image" -f benchmarks/edit-pilot/Dockerfile .
run="$(node_modules/.bin/tsx benchmarks/edit-pilot/prepare.ts)"
echo "$run"
"$python" -I benchmarks/edit-pilot/infer.py --count-only "$work/$model" \
  < "$run/requests.jsonl" > "$run/counts.jsonl"
"$python" -I benchmarks/edit-pilot/infer.py "$work/$model" \
  < "$run/requests.jsonl" > "$run/answers.jsonl"
node_modules/.bin/tsx benchmarks/edit-pilot/score.ts "$run" "$(cat "$work/image")" > "$run/score.json"
node -e 'console.table(require(process.argv[1]).summary)' "$run/score.json"
```

The scorer regenerates the requests and verifies order, frame hashes,
token counts and completion before invoking Docker. It pins the qualified
runtime fingerprint. After a runtime upgrade, requalify it separately.
A different image or checkout can be tested by replaying the controls,
never by editing an old result. Treat all artifacts, especially generated
patches, as sensitive temporary data. Keep them out of Git. The run
directory is useful for inspection and does not constitute publication
evidence under the [acceptance rules](../ACCEPTANCE.md).

## Can the model quote the old text?

[SWE-Edit](https://aclanthology.org/2026.findings-emnlp.485/) studies how
edit format affects execution. Here a correct file path still leaves two
questions. Did a pack show the exact text to replace? Does one rendering
of the reviewed change fit the response limit?

This separate diagnostic was designed after inference began and before
reading candidate edits. It uses the reviewed fixes only in the evaluator.
It reads the original requests and input counts, without reading answers,
running an editor or changing the scoring rules. From a full clone, use
the environment from the preceding section.

```bash
node_modules/.bin/tsx benchmarks/edit-pilot/reference.ts \
  "$run" "$python" "$work/$model" > "$run/reference.json"
```

For each of the 21 tasks, verify the reviewed patch against Git and derive
zero-context hunks. [Group neighboring changes](reference-edits.ts) within
a file and try up to three unchanged lines on each side to obtain unique
literal matches. Minimize the compact JSON byte length over these whole-line
choices, with up to six edits across all files. Apply the result through
the pilot parser in memory and compare every changed file to the recorded
fix. No context arm participates in choosing this representation.

The vocabulary-only tokenizer matched all 147 original prompt hashes and
input counts. We could reproduce 20 fixes under the edit count and size
limits. Eight fit below 512 output tokens, reserving a token to stop.
At 1,024 and 2,048 output tokens the same encodings would fit 13 and 18.
These are counts of reference encodings. A shorter match, a different
grouping or an alternative valid fix could also work.

| Context | All changed paths | At least one match | Every match | Every match and fits |
| --- | ---: | ---: | ---: | ---: |
| Empty | 0 | 0 | 0 | 0 |
| Text | 11 | 7 | 1 | 1 |
| Structural | 10 | 5 | 1 | 1 |
| Complete files | 1 | 1 | 1 | 1 |
| Leading lines | 10 | 4 | 1 | 1 |
| Reversed | 10 | 5 | 1 | 1 |
| Single window | 7 | 5 | 1 | 1 |

Each cell counts tasks out of 21. A match requires the full literal
`before` string, including whitespace, inside one item at the right path.
An unrepresented fix contributes zero matches. The model may infer missing
text. These counts neither determine task success nor exclude any tasks.

### What can another file read recover?

[CORE-Bench](https://aclanthology.org/2026.emnlp-main.1604/) separates
finding edit locations from gathering broader context. Here we ask a
narrower question after the original trial. If a client keeps its initial
pack and can request whole files, how often could it quote every old
string in the whole-line reference above?

The [follow-up diagnostic](follow-up.ts) uses the same 21 tasks and
frozen requests. **Shown** means the paths in the original 1,024-token
pack, in first appearance order. **Ranked** uses the paths of the ten
retrieved chunks before packing. Only the harness had that wider list.
The original editor had no tools.

For each task and allowance, start with an empty list of extra reads.
Visit each distinct path once, in order. Skip files that do not fit and
read later files if space remains. Charge the complete pre-fix text,
including repeated lines, at one estimated token per four UTF-16 code
units rounded up per file. Every initial pack stays visible. The selector
sees neither the fix nor the editor's answer.

Each cell counts tasks out of 21 with every literal match visible in the
combined context. A match must occur inside one item at the correct path.
The one fix without an encoding remains a miss. The final column gives
the best possible result on the ranked list if the choice of files used
the answer. Compute its cost by summing the full files that contain
missing matches, once per path. This bound applies only to whole-file
reads and this particular encoding.

| Initial search | Extra tokens per task | Shown | Ranked | Ranked with known fix |
| --- | ---: | ---: | ---: | ---: |
| Structural | 0 | 1 | 1 | 1 |
| Structural | 1,024 | 1 | 1 | 1 |
| Structural | 4,096 | 2 | 2 | 3 |
| Structural | 8,192 | 5 | 6 | 10 |
| Structural | 16,384 | 10 | 12 | 17 |
| Structural | 32,768 | 10 | 17 | 17 |
| Text | 0 | 1 | 1 | 1 |
| Text | 1,024 | 1 | 1 | 1 |
| Text | 4,096 | 2 | 2 | 3 |
| Text | 8,192 | 5 | 7 | 11 |
| Text | 16,384 | 9 | 13 | 17 |
| Text | 32,768 | 11 | 16 | 17 |

At 4,096 extra tokens, the wider list increased total source read from
36,790 to 71,702 estimated tokens for structural search and from 20,141
to 61,939 for text. Both stayed at two complete tasks. At 16,384 extra
tokens, the ranked lists cost 314,198 and 313,650 tokens respectively.
They contained every changed path on 17 tasks each. Reading them in order
left five and four of those tasks incomplete.

This simulation excludes tool messages, paths, prompt formatting and
generation. Larger budgets exceed the original editor's input limit.
No editor ran here. Keep the original pass counts and test a client's
read decisions separately before changing retrieval.

Use a full clone with the reviewed Git objects and project dependencies.
If you already have the original `requests.jsonl` and `audit.json`,
set `run` to their directory and skip the first command. Otherwise,
`prepare.ts` rebuilds the requests from a local cache of
`Xenova/bge-small-en-v1.5` with remote model access disabled.
The second command needs no model. It verifies the request stream,
candidate lists, pre-fix sources and patches. The JSON report includes
the actual read count, estimated extra tokens and misses at each limit.

```bash
run="$(node_modules/.bin/tsx benchmarks/edit-pilot/prepare.ts)"
node_modules/.bin/tsx benchmarks/edit-pilot/follow-up.ts "$run" > "$run/follow-up.json"
```

#### Do smaller reads recover more?

[read-policies.ts](../read-policies.ts) repeats the study with smaller
reads. It keeps the same 21 tasks, frozen requests, 1,024-token packs and
candidate order, and compares four policies on each path list:

- **Whole** is the control above.
- **Prefix**, **Match** and **Unseen** divide what remains across the paths
  left, rounding up and carrying unspent space forward. A file that fits
  its share is read in full. Otherwise Prefix takes the longest run of
  complete opening lines, Match takes the built-in query excerpt, and
  Unseen takes the same excerpt while ignoring lines the pack already
  showed for that path. A policy without an excerpt skips the path.

Selectors see only the task text, the initial pack, candidate paths and
pre-fix source. The reviewed fix is reconstructed after every policy has
selected. Each returned item is charged separately, including repeated
lines and clipping markers. Items and the UTF-8 bytes the selector
examined are recorded beside the tokens: each returned file for Whole,
the returned lines for Prefix, and every scored line of every candidate
for Match and Unseen. These are not total agent cost. No editor ran.

Tasks out of 21 with every literal match visible, ranked paths:

| Initial search | Extra tokens | Whole | Prefix | Match | Unseen | Gains | Losses | Ties |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Structural | 0 (initial pack) | 1 | 1 | 1 | 1 | 0 | 0 | 21 |
| Structural | 1,024 | 1 | 1 | 1 | 1 | 0 | 0 | 21 |
| Structural | 4,096 | 2 | 1 | 1 | 1 | 0 | 1 | 20 |
| Structural | 8,192 | 6 | 1 | 1 | 1 | 0 | 5 | 16 |
| Structural | 16,384 | 12 | 4 | 2 | 3 | 1 | 10 | 10 |
| Structural | 32,768 | 17 | 8 | 7 | 9 | 0 | 8 | 13 |
| Text | 0 (initial pack) | 1 | 1 | 1 | 1 | 0 | 0 | 21 |
| Text | 1,024 | 1 | 1 | 1 | 1 | 0 | 0 | 21 |
| Text | 4,096 | 2 | 1 | 1 | 2 | 1 | 1 | 19 |
| Text | 8,192 | 7 | 2 | 1 | 2 | 0 | 5 | 16 |
| Text | 16,384 | 13 | 4 | 2 | 3 | 0 | 10 | 11 |
| Text | 32,768 | 16 | 11 | 11 | 10 | 1 | 7 | 13 |

Gains, losses and ties pair Unseen with Whole on the same task. Reading
only the paths already shown never exceeded Whole beyond 4,096 tokens.
There Prefix completed 3 tasks under structural search and 4 under text
search, against 2 for Whole. At 32,768 tokens every policy completed the
same 10 and 11 tasks from the shown paths, against 17 and 16 for Whole on
all ranked paths, because the wider list holds changed files the pack
never showed.

At 4,096 extra tokens on ranked paths:

| Initial search | Policy | Items | Tokens | Examined | Matches visible | Unique lines visible |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Structural | Whole | 43 | 71,702 | 0.29 MB | 14 of 86 | 30 of 323 |
| Structural | Prefix | 144 | 85,707 | 0.34 MB | 20 of 86 | 48 of 323 |
| Structural | Match | 144 | 85,741 | 2.97 MB | 23 of 86 | 79 of 323 |
| Structural | Unseen | 142 | 85,613 | 2.97 MB | 26 of 86 | 73 of 323 |
| Text | Whole | 39 | 61,939 | 0.25 MB | 15 of 86 | 42 of 323 |
| Text | Prefix | 127 | 85,824 | 0.34 MB | 22 of 86 | 67 of 323 |
| Text | Match | 127 | 85,912 | 2.63 MB | 23 of 86 | 92 of 323 |
| Text | Unseen | 124 | 85,886 | 2.63 MB | 32 of 86 | 114 of 323 |

Smaller reads showed more individual matches and reference lines but
completed no more tasks. A task counts only when every literal match is
visible, and the missing matches often sit in different parts of large
files. Whole files completed more tasks from 8,192 tokens upward under
either search. The excerpt policies always spend the whole allowance,
adding three times the items and examining ten times the source, while
Whole left a sixth to a quarter of its allowance unspent. The
[public issues](../PACK-COVERAGE.md#which-extra-reads-recover-a-reference)
ask the narrower question of a single reference.

Reproduce with the same run directory. The command needs no model and
verifies the request stream, candidate lists, sources and patches again.

```bash
node_modules/.bin/tsx benchmarks/read-policies.ts --calibration "$run" > "$run/read-policies.json"
```

### How much of a replacement is unchanged?

[To Diff or Not to Diff?](https://aclanthology.org/2026.findings-acl.1483/)
studies structure-aware diffs and training a model to choose its output
format. Here we keep the format, edit groups and six-edit limit fixed.
To isolate the cost of quoting unchanged text, run this second diagnostic.

```bash
node_modules/.bin/tsx benchmarks/edit-pilot/reference.ts \
  "$run" "$python" "$work/$model" --trim > "$run/trimmed.json"
```

For each replacement, remove identical prefixes and suffixes from both
sides in whole Unicode code points. Keep a nonempty match that occurs
exactly once in the original file, counting overlapping occurrences.
Choose the cuts that save the most escaped JSON bytes, keeping more of
the prefix on ties. Check the resulting edits against the same parser
and recorded files before counting tokens. This search ignores the packs
and the tokenizer when choosing cuts.

All 20 renderings became shorter, from 28,038 to 26,398 tokens in total.
Reserving one token to stop, 10 fit at 512, 14 at 1,024 and 18 at 2,048.
At 512, every nonempty selection policy above still showed every required
match for just one fitting reference. The known-location control below
showed all matches for all 10. This measures one way to express a known
change. It leaves the prompts, model and scoring rules untouched.

## Separate sensitivity control using known locations

The original pilot asks about selection and editing together. This control
asks whether the editor can use code from the right locations. We designed
it after the reference analysis and before inspecting model edits. Keep
its 21 new requests separate from the 147 original requests. It uses
information unavailable at deployment and is ineligible for promotion.

[Select](locations.ts) complete old-side hunks from the reviewed patch in
recorded order. Skip a hunk that does not fit. Expand each retained range
one whole line on the left and then one on the right, in turn, until no
more lines fit. Never share a line between two ranges. Allow ten excerpts
and 1,024 estimated source tokens. Keep a task even when nothing fits.
Read the text only from the original base revision. No new-side text, hunk
headers, offsets, tests, identifiers or scores go into the prompt.

The frozen request SHA-256 is
`46cfde86b675ba2a2c49849ea20ab4b2209584b74ed8caac86ab026d4de0015a`.
There are 99 excerpts in 21 prompts with 1,058 to 1,395 input tokens.
The reference diagnostic above also checks this selection. It shows
all touched paths on 20 tasks, at least one literal match on 19 and every
match on 14. All eight encodings below 512 tokens have all their matches.

Sort by the same seeded rule with the label `locations`. Run only after
the original generation finishes. Keep the identical model, prompt frame,
decoding, tool restrictions, budgets, timeout and single-attempt rule.
Rebuild the inputs and replay the 105 isolation controls before grading.
Use the same passing criteria and retain every miss, error and timeout.
Report applicability, passing tasks, paired gains and losses against
structural context, usage and unrelated edits separately. Changes in
success here can guide another calibration experiment. They cannot show
what a deployable selector would achieve.

```bash
control="$(node_modules/.bin/tsx benchmarks/edit-pilot/location-control.ts prepare)"
"$python" -I benchmarks/edit-pilot/infer.py --count-only "$work/$model" \
  < "$control/requests.jsonl" > "$control/counts.jsonl"
"$python" -I benchmarks/edit-pilot/infer.py "$work/$model" \
  < "$control/requests.jsonl" > "$control/answers.jsonl"
node_modules/.bin/tsx benchmarks/edit-pilot/location-control.ts score \
  "$control" "$(cat "$work/image")" > "$control/score.json"
```

## Can the editor point to lines instead of quoting them?

[Fit, Not Format](https://www.preprints.org/manuscript/202610.1889) reports
that line ranges can reduce copying and introduce wrong-line edits.
The [Hashline experiment](https://stencil.so/blog/the-harness-problem)
also tests referencing code shown to the model. We test one local design
with visible line numbers and exact source verification. We fixed it before
reading the model's answers. This is an exploratory comparison on the
same calibration set, separate from the original trial.

[Number](line-edits.ts) each source line in display order, starting at one
per prompt. Keep the original path, text and order, including gaps. Give
the model the same task with new instructions and a [new output grammar](infer_lines.py).
For example, `{"edits":[{"from":4,"to":5,"lines":["  return x;"]}]}`
replaces two complete lines with one. An empty array of lines deletes the
range. Preserve line endings. Refuse to cross an item boundary or gap.

Compile each range to a literal replacement. To resolve repeated lines,
try up to three unchanged lines from the same visible block on each side.
Require a unique match in the original file and reject conflicting
locations, partial lines and overlaps. Do not correct the model's line
numbers. The existing [literal parser](edits.ts) and isolated tests judge
the compiled edit. A valid match can still be the wrong line for the task.

Compare three pairs of 21 tasks, using text, structural and known-location
context separately. A different prompt and grammar, the visible numbering
and the restriction to visible lines change together. Keep the original
model, budgets, timeout and single attempt. Sort by the same seed rule
using `lines-` before each condition name. Retain failures and missing
usage. Report applicability, test passes, paired gains and losses against
the corresponding literal run, unrelated files, token use and runtime.
Only the known-location condition receives privileged selection.

The 63 requests have SHA-256
`a00dc0ef01c496d22d3ec753e00a262ace71cfbbaaeb7b9d885238b62ad615c8`.
All inputs fit, from 1,342 to 1,745 tokens. The [scorer](line-control.ts)
checks the original inputs, numbered requests, both adapter hashes and all
105 controls. For a new comparison, run all three groups with the same
current image. Keep the full clone and variables from the earlier steps.

```bash
lines="$(node_modules/.bin/tsx benchmarks/edit-pilot/line-control.ts prepare "$run")"
"$python" -IB benchmarks/edit-pilot/infer_lines.py --count-only "$work/$model" \
  < "$lines/requests.jsonl" > "$lines/counts.jsonl"
"$python" -IB benchmarks/edit-pilot/infer_lines.py "$work/$model" \
  < "$lines/requests.jsonl" > "$lines/answers.jsonl"
test ! -e "$lines/score.json" &&
node_modules/.bin/tsx benchmarks/edit-pilot/line-control.ts score-current \
  "$run" "$lines" "$(cat "$work/image")" > "$lines/score.json"
```

For the historical comparison, use the [original inputs and judge](#run-identity)
for the literal runs. The original `score` command still requires the
historical runtime. In a fresh numbered run directory, stop after generating
the answers above and use the following commands in place of `score-current`.
Never mix scores across images.

```bash
prior=325dcd6d6b2650af4c30d4ec707406283cb863ee
git -c tar.umask=0022 archive "$prior" package.json package-lock.json \
  benchmarks/edit-pilot/Dockerfile benchmarks/edit-pilot/judge.ts benchmarks/task-success |
  docker build --iidfile "$work/line-image" -f benchmarks/edit-pilot/Dockerfile -
test ! -e "$lines/score.json" &&
node_modules/.bin/tsx benchmarks/edit-pilot/line-control.ts score \
  "$run" "$lines" "$(cat "$work/line-image")" > "$lines/score.json"
```

### Numbered edit results

On December 23, 2026, none of the 63 attempts passed. Of the 31 edits
that applied, 16 failed tests and 15 failed to load. Application counts
alone hide changes in which tasks the model could edit. For structural
context, each format applied 11 changes, but only three tasks overlapped.

Each row covers 21 tasks. **Gained/lost** counts newly applicable edits and
lost applicable edits against the corresponding literal run. Both formats
had zero passes in these three groups, so there were no paired pass gains
or losses. **Outside** has the same meaning as in the literal trial.

| Selection | Applied | Gained/lost | Outside | Failed tests | Failed to load | Passed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Text | 12 | 8/7 | 6 | 9 | 3 | 0 |
| Structural | 11 | 8/8 | 5 | 5 | 6 | 0 |
| Known locations | 8 | 4/7 | 0 | 2 | 6 | 0 |

| Selection | Input | Extra input vs literal | Known output | Inference s | Candidate tests s |
| --- | ---: | ---: | ---: | ---: | ---: |
| Text | 32,281 | 7,942 | 2,323 | 2,316.7 | 26.3 |
| Structural | 33,375 | 8,594 | 1,947 | 1,756.8 | 22.9 |
| Known locations | 32,666 | 7,551 | 2,030 | 1,779.0 | 16.2 |

The text run includes one timeout with unknown output usage and one
response at the 512-token limit. Both count as misses. The numbered run
used `57d4916`, the same checkpoint, and the historical judge. The 105
controls matched in 243.6 seconds. No attempt was retried. Numbering,
instructions, grammar and allowed ranges changed together.

## Where did the edits land?

Across 231 attempts on the same 21 tasks, 100 edits applied. Of these,
55 touched a file in the reviewed fix and 11 touched at least one of the
same sites. No edit covered every reviewed site or reproduced the full
fix byte for byte. These counts describe overlapping groups of tasks.
Alternative implementations can pass without matching a reference, and
editing the same line can still produce the wrong behavior.

The [diagnostic](locality-report.ts) replays the parser, verifies each
graded replacement digest, and checks the saved controls against the
retained test events. It runs no generated code. It compares each edit
and the reviewed fix to the same pre-fix files. A site is an original
line removed or replaced, or the gap where a pure insertion occurred.
**Nearby** includes exact matches and counts distances up to three lines
in the same file. A gap lies halfway between its neighbors.

| Selection | Applied | Same file | Nearby | Same site | Added/removed lines | Reviewed lines on these tasks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Task alone | 0 | 0 | 0 | 0 | 0/0 | 0/0 |
| Text | 11 | 4 | 0 | 0 | 16/10 | 848/116 |
| Structural | 11 | 4 | 0 | 0 | 24/10 | 724/49 |
| Whole files | 6 | 1 | 0 | 0 | 50/6 | 604/25 |
| Leading lines | 11 | 5 | 1 | 1 | 16/13 | 703/51 |
| Reversed | 9 | 5 | 0 | 0 | 13/10 | 650/93 |
| First file window | 10 | 5 | 1 | 1 | 14/9 | 743/56 |
| Known locations | 11 | 11 | 7 | 6 | 96/15 | 744/71 |
| Numbered text | 12 | 6 | 2 | 2 | 22/30 | 439/247 |
| Numbered structural | 11 | 6 | 1 | 0 | 36/37 | 657/313 |
| Numbered known locations | 8 | 8 | 5 | 1 | 19/37 | 576/81 |

We fixed this diagnostic before inspecting or grading the numbered
answers, after the literal trial. The [alignment](locality.ts) keeps line
endings, strips equal prefixes then suffixes, and finds a longest common
subsequence. Ties remove the earlier original line first. Repeated lines
can give several valid alignments. Across all 21 reviewed fixes, the
reference check found 444 sites in 31 file changes. Comparing every fix
with itself recovered all sites. Keep this diagnostic separate from the
test verdict.

```bash
node_modules/.bin/tsx benchmarks/edit-pilot/locality-report.ts "$run" "$control" "$lines"
```

## Can the editor make one specified change?

The [operator control](operator-control.ts) removes retrieval and diagnosis
from the task. Each prompt names a file, two operands and the required
operator. It shows the comparison and up to four surrounding lines on
either side. In one version we flipped `===` and `!==`. In the other we
left the file alone. A repair must reproduce the original file exactly.
The clean version requires an explicit empty edit list. The scorer compares
files in memory and never executes generated text.

We fixed the protocol after the literal trial, before inspecting any
numbered answers. TypeScript 5.9.3 finds simple comparisons in the
[51-file fixture](../fixtures/self-corpus.json). We exclude ambiguous
matches and take eight sites for each operator, one per file. Select
`!==` first, then `===`, in ascending order of the SHA-256 of JSON
`[127, path, operatorOffset]`. Both formats use the same 16 sites and
the same shuffled order. The scorer checks reference edits in both
formats before accepting a run. We kept the original model, decoding
settings, timeout and single attempt.

Use the Python environment, model file and variables from
[local reproduction](#reproduce-locally). This control needs neither
an embedding model nor Docker.

```bash
ops="$(node_modules/.bin/tsx benchmarks/edit-pilot/operator-control.ts prepare)"
for format in literal numbered; do
  adapter=benchmarks/edit-pilot/infer.py
  if [ "$format" = numbered ]; then adapter=benchmarks/edit-pilot/infer_lines.py; fi
  "$python" -IB "$adapter" --count-only "$work/$model" \
    < "$ops/$format-requests.jsonl" > "$ops/$format-counts.jsonl"
  "$python" -IB "$adapter" "$work/$model" \
    < "$ops/$format-requests.jsonl" > "$ops/$format-answers.jsonl"
done
node_modules/.bin/tsx benchmarks/edit-pilot/operator-control.ts score "$ops" > "$ops/score.json"
```

### Operator results

The literal editor repaired 14 of 16 flipped comparisons, including all
four repaired by the numbered editor. Neither editor explicitly declined
an edit on any clean input. No pair passed both checks. The native grammar
sampler accepted the tokenized empty edit list and end token in both
formats, with or without a space after the colon.

| Format | Exact repairs | Explicit skips on clean files | Clean files changed | Clean attempts rejected |
| --- | ---: | ---: | ---: | ---: |
| Literal | 14/16 | 0/16 | 1/16 | 15/16 |
| Numbered | 4/16 | 0/16 | 10/16 | 6/16 |

On clean inputs, the literal validator rejected 12 no-op replacements
and three missing matches. The numbered validator rejected six no-ops.
On flipped inputs, one literal attempt was a no-op and one had no match.
Ten numbered changes applied incorrectly and two were no-ops. An explicit
skip measures instruction following. A rejected operation also leaves
the file safe, so report both.

All 64 calls stopped normally. Literal inputs used 254–342 tokens each
(9,116 total), with 1,300 output tokens over 698.3 seconds. Numbered
inputs used 289–377 tokens (10,232 total), with 989 output tokens over
604.1 seconds. Times exclude model loading. The [tests](../../tests/benchmark-operator-control.test.ts)
pin both request streams. An independent check reconstructed every
flipped example and prompt and verified which attempts passed. This
deliberately specified task gives no estimate of real issue resolution.

## Does an explicit choice prevent unnecessary edits?

On a second set of 16 files, making the editor choose `keep` or `edit`
prevented two unnecessary changes. Both formats repaired the same 14
flipped comparisons. Only two of the 16 pairs passed both checks.

| Output format | Exact repairs | Explicit skips on clean files | Both checks | Clean files changed |
| --- | ---: | ---: | ---: | ---: |
| Literal | 14 | 0 | 0 | 7 |
| Explicit choice | 14 | 2 | 2 | 5 |

We specified the comparison before generating answers on these files.
We used every remaining eligible file in the fixture, one site each,
with the same selection and ordering rule. Five required `!==` and
eleven required `===`. Both conditions received exactly the same tasks
and excerpts. The [choice adapter](infer_choice.py) changed the system
instructions and grammar together. It accepts `{"action":"keep"}` or
`{"action":"edit","edits":[…]}` with one to six literal replacements.
The model, seed, limits and validator stayed fixed. No retries or candidate
execution were allowed.

The primary outcome was an exact repair **and** an explicit skip at the
same site. We required more such pairs, at least as many exact repairs
and no increase in clean files changed. Two pairs improved and none
regressed. All five clean files changed under the new format also
changed under the original. Neither format explicitly skipped a broken
input. On broken inputs each had one no-op and one missing match.
On clean inputs the original had eight no-ops and a missing match.
The choice format had seven no-ops, a missing match and one response
that reached the 512-token limit. We counted the truncated response as
a failure and kept the clean file intact.

| Output format | Input tokens (range per call) | Output tokens | Inference time |
| --- | ---: | ---: | ---: |
| Literal | 9,240 (243–343) | 1,266 | 653.7 s |
| Explicit choice | 10,104 (270–370) | 1,735 | 1,347.6 s |

Usage was available for all 64 attempts. The truncated response took
355.2 seconds. Both arms ran on a shared CPU, literal first, so the
times include differences in load. The native sampler accepted all 64
reference replies with their end tokens. A separate checker initially
treated the literal baseline as numbered edits. After correcting that
dispatch, we reconstructed each file and checked every verdict against
the unchanged score report.

This clears the small control's decision rule. Five unnecessary changes
and the extra output cost argue for keeping the format experimental.
The two groups come from the same familiar repository. Compare formats
within each group only.

To repeat with the same [local environment](#reproduce-locally), run
the following from the project root. The commands need the editor model
and Python environment only. Keep the responses private.

```bash
pair="$(node_modules/.bin/tsx benchmarks/edit-pilot/operator-control.ts prepare-choice)"
for format in baseline choice; do
  adapter=benchmarks/edit-pilot/infer.py
  if [ "$format" = choice ]; then adapter=benchmarks/edit-pilot/infer_choice.py; fi
  "$python" -IB "$adapter" --count-only "$work/$model" \
    < "$pair/$format-requests.jsonl" > "$pair/$format-counts.jsonl"
  "$python" -IB "$adapter" "$work/$model" \
    < "$pair/$format-requests.jsonl" > "$pair/$format-answers.jsonl"
done
node_modules/.bin/tsx benchmarks/edit-pilot/operator-control.ts score-choice "$pair" > "$pair/score.json"
```
