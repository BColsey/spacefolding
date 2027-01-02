# How oversized code fits in a context pack

A path can help an agent find a file. It cannot show the implementation of a
function. When a relevant chunk exceeds the remaining budget, Spacefolding
tries to return a few useful lines without removing any complete chunks.

## Selection

[The selection policy](../src/core/retrieval-policy.ts) removes split parents
and applies the mode's score and per-path limits. [The budget
filler](../src/core/budget.ts) visits the surviving chunks in order, skips
duplicates and accepts each chunk that fits. This is a greedy pass. A small
lower-ranked chunk may fit when a larger higher-ranked one did not.

[The orchestrator](../src/pipeline/orchestrator.ts) then considers at most
five budget omissions in descending score order. Previously accepted chunks
keep their position. A display label based on dependency count does not change
the order. Direct callers of `fillBudget` can separately protect explicit hot
IDs from compression.

## How the default selector chooses lines

[The selector](../src/core/code-excerpt.ts) works on the indexed chunk. A
chunk may already include an import prefix or text from an adjacent chunk.

1. Extract ASCII identifiers and their camel-case and underscore-separated
   parts. Ignore common query words. Each matching term shares one point
   across the lines containing it. Repeating a term on one line earns no
   extra points.
2. Give lines starting with `import`, `from` or `use` a quarter of their
   weight. Double it instead when the opening line asks about imports.
   This leaves imports in a pasted example lower down the query out of
   the intent decision. Lines already in selected siblings get zero weight.
3. Sweep a window of consecutive complete lines through the chunk. Keep the
   sum of weights and the sum of line numbers times weights. These let the
   selector favor windows with context on both sides of the matches without
   rescanning each window. Ties keep the earlier window.
4. Mark clipped sides with `[…]`. An excerpt at a chunk boundary pays
   for one marker. When more candidates remain, allow half
   the spare budget, rounded up, with a floor of 384 and a cap at the remaining
   space. The final attempt can use all remaining space. After the first
   selection, skip code fragments when fewer than 64 estimated tokens remain.

These are calibration choices. They favor function bodies and can miss
edits near the beginning of a file, especially imports. A query written
entirely in another script can yield no identifier matches. An unbroken
line may be too long to include. When there is no usable match, the
default provider can supply a file reference if it fits and the file is
not already represented by a sibling.

## Direct name lookups

Ask for `fillBudget` by itself to favor its implementation. The query must
be one case-sensitive ASCII identifier, optionally enclosed in matching
single quotes, double quotes or backticks. A question like `who calls
fillBudget` keeps the ordinary matching window.

The default packer reads the function or method range in the same database
snapshot as the ranked source. Two indexed definitions with the same name
disable this step, even when the candidate limit hides the second one.
This includes two indexed copies from overlapping chunks.

When the index has no range, the packer can recognize a JavaScript or
TypeScript signature such as `function collectIds<T>(items: T[])` in
the retrieved source. It first checks the full-text index for mentions.
If any matching chunk falls outside the captured candidates, or more
than 16 chunks match, it keeps the ordinary excerpt. The scan accepts
one implementation and skips calls and overloads without a body. It
does not write new symbols or change the ranking. No reindex is needed.

This fallback is conservative. It checks at most 32 exact occurrences,
with limits of 128 characters for the name, 4,096 UTF-16 code units
after it for the signature and 32,768 per source chunk. It can miss
unusual syntax or decline a name that also appears in unrelated files.

After ordinary packing, the engine can move an existing clipped excerpt
to include the entire range. It keeps the lines that mention the name.
If the body needs more room, it uses unspent capacity first, then trims
outer lines from later clipped code excerpts in reverse order. Trimming
protects the span between mentions and leaves at least 64 estimated tokens
per shortened excerpt. With only partial identifier matches it protects
the middle line, so some supporting detail can disappear.

If this first plan fails, the packer retries from the original excerpts.
Identical calls can occur far apart. When the entire displayed passage
matches at just one position in the indexed chunk, the retry protects the
calls at that position. With an ambiguous match it still protects every
copy. For each later excerpt it checks both margins in one linear scan.
It keeps the longest passage that fits its allowance or, if that fails,
the shortest permitted passage to free space for the next step. The
64-token floor and protected lines still apply. The original pack stands
unless the entire plan fits. See the [paired replay](../benchmarks/PACK-COVERAGE.md#fitting-a-definition-on-retry).

A range can be incomplete at a chunk boundary or when the fallback
parser misreads a signature.
The engine skips an unconfirmed Python ending at a nonfinal split. It
keeps adjacent Rust doc comments and simple attributes, and single-line
Java annotations. A marker denotes a cut in the indexed source. Check the
file for surrounding code or a definition split across multiple chunks.
See the [direct lookup results](../benchmarks/PACK-COVERAGE.md#direct-name-lookups)
for the measured gains and tradeoffs.

## Accounting and provenance

The normal compression provider still handles non-code summaries. Choosing a
different provider also delegates code summaries to that provider. The engine
recounts the returned text using the [content estimator](../src/providers/token-estimator.ts)
and rejects empty or oversized results. Remote providers can still incur costs
for discarded responses.

An accepted summary or excerpt has tier `compressed` and a temporary ID ending
in `__compressed`. Detailed JSON exposes `compressedFrom`. The indexed chunk
is unchanged. Content estimates exclude response formatting and are distinct
from tokenizer usage and billing.

See the [replay instructions](howto/run-benchmarks.md#measure-source-coverage)
and the [research rationale](../benchmarks/ENGINEERING-LOG.md#research-behind-the-choices).
