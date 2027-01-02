---
name: retrieve-context
description: Use when you do not know where to look in this codebase - which files an issue touches, how a feature works, where a behaviour is implemented, or how a bug crosses modules. Searches the local Spacefolding index and returns the files to read with code from the best matches. For an exact name or string, plain text search is faster.
---

# Find code with the Spacefolding index

```
get_context_for_task({ task: "<what you are trying to do, in plain words>" })
```

The reply lists the matching files, best first, then code from the best matches, in at
most 8,000 characters. Read the listed files for the rest. For a narrower follow-up, call
`retrieve_context({ query: "<question>" })`.

Use it before editing unfamiliar code, when tracing a bug across modules, or when a text
search returns too much. If you already know the name, string or path, search for it
directly instead.

The index can lag behind the disk after a branch switch or an edit made outside Claude
Code. Read a file before you edit it.

If a reply says the index is empty, the project was too large to index at session start or
lies outside `SF_INGEST_ROOTS`. Call `ingest({ path: "<absolute project path>" })` and
try again. Only the working directory and `SF_INGEST_ROOTS` can be indexed.
