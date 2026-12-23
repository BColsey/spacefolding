import Database from 'better-sqlite3';

type BaselinePath = { id: string; path: string };

/** Build no corpus copy for indexed strategies. Lexical baselines can stream
 * the text in insertion order. The paths-only strategies never read it. */
export function baselineInputs(dbPath: string) {
  let paths: BaselinePath[] | undefined;
  return {
    rows: {
      *[Symbol.iterator]() {
        const db = new Database(dbPath, { readonly: true });
        try {
          yield* db.prepare('SELECT id, path, text FROM chunks ORDER BY rowid')
            .iterate() as Iterable<BaselinePath & { text: string }>;
        } finally { db.close(); }
      },
    },
    paths() {
      if (paths) return paths;
      const db = new Database(dbPath, { readonly: true });
      try {
        paths = db.prepare('SELECT id, path FROM chunks ORDER BY rowid').all() as BaselinePath[];
        return paths;
      } finally { db.close(); }
    },
  };
}

type Row = {
  id: string; source: string; path: string | null; parentId: string | null;
  metadata: string; tokensEstimate: number;
};

function incomplete(reason: string): never {
  throw new Error(`Incomplete benchmark index (${reason}). Check MAX_CHUNKS and rebuild any stale benchmark cache.`);
}

/** A complete set of embeddings can still describe only the files left after
 * eviction. Check the actual paths and split trees before scoring or caching.
 * Read metadata only, including when the database came from a cache. */
export function inspectIndexedCorpus(dbPath: string, paths: Iterable<string>) {
  const pending = new Set<string>();
  for (const path of paths) {
    if (pending.has(path)) incomplete('duplicate input path');
    pending.add(path);
  }
  if (!pending.size) incomplete('no input files');
  const db = new Database(dbPath, { readonly: true });
  try {
    const parents = new Map<string, { path: string; count: number }>();
    const children = new Map<string, { path: string; total: number; indices: Set<number> }>();
    const leaves: { id: string }[] = [];
    let chunks = 0, totalTokensEstimate = 0;
    const rows = db.prepare('SELECT id, source, path, parentId, metadata, tokensEstimate FROM chunks ORDER BY rowid');
    for (const row of rows.iterate() as Iterable<Row>) {
      const { id, path, parentId } = row;
      if (!path || row.source !== 'file') incomplete('unexpected source');
      const { split, childCount, splitIndex, splitTotal } = JSON.parse(row.metadata);
      if ((split !== undefined && typeof split !== 'boolean') || (!split && childCount !== undefined)) {
        incomplete('invalid split metadata');
      }
      chunks++;
      totalTokensEstimate += row.tokensEstimate;
      if (parentId === null) {
        if (!pending.delete(path)) incomplete('unexpected or duplicate file');
        if (splitIndex !== undefined || splitTotal !== undefined) incomplete('orphaned child');
        if (split === true) {
          if (!Number.isSafeInteger(childCount) || childCount < 1) incomplete('invalid child count');
          parents.set(id, { path, count: childCount });
          continue;
        }
      } else {
        if (split || !Number.isSafeInteger(splitTotal) || !Number.isSafeInteger(splitIndex)
            || splitIndex < 0 || splitIndex >= splitTotal) incomplete('invalid split child');
        const group = children.get(parentId) ?? { path, total: splitTotal, indices: new Set<number>() };
        if (group.path !== path || group.total !== splitTotal || group.indices.has(splitIndex)) {
          incomplete('inconsistent split children');
        }
        group.indices.add(splitIndex);
        children.set(parentId, group);
      }
      leaves.push({ id });
    }
    if (pending.size) incomplete(`${pending.size} missing ${pending.size === 1 ? 'file' : 'files'}`);
    if (children.size !== parents.size) incomplete('missing parent or children');
    for (const [id, parent] of parents) {
      const group = children.get(id);
      if (!group || group.path !== parent.path || group.total !== parent.count || group.indices.size !== parent.count) {
        incomplete('split file lost or mismatched a child');
      }
    }
    const counts = db.prepare(`SELECT (SELECT COUNT(*) FROM code_symbols) AS symbols,
      (SELECT COUNT(*) FROM code_references) AS refs`).get() as { symbols: number; refs: number };
    return { chunks, totalTokensEstimate, leaves, ...counts };
  } finally {
    db.close();
  }
}
