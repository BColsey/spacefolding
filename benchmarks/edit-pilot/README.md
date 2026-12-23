# Local editing pilot

This is a calibration experiment on the 21 reviewed [Spacefolding tasks](../task-success/calibration/qualification-v2).
It asks whether a small, offline code model can apply a change that passes
the retained tests after seeing one context pack. It exercises the path
from selection to a tested edit. The tasks have already informed development.
A win here cannot justify a release claim or a change to retrieval defaults.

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
