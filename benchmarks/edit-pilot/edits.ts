import { isSafeRepoRelativePath } from '../task-success/paths.js';

type Edit = { start: number; end: number; after: string };
type Patch =
  | { status: 'applicable'; edits: number; replacements: [string, string][] }
  | { status: 'malformed' | 'no_edit' | 'missing_file' | 'missing_match' | 'ambiguous' | 'overlap' | 'unchanged' };

function record(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && !value.includes('\0') && Buffer.from(value).toString() === value;
}

/** Match on immutable originals. Compose edits in reverse order, all or nothing.
 * Text returned here is data. Only the one-use judge container may write it. */
export function parseEdits(completion: string, files: ReadonlyMap<string, string>): Patch {
  if (Buffer.byteLength(completion) > 64 * 1024) return { status: 'malformed' };
  let parsed: unknown;
  try { parsed = JSON.parse(completion); } catch { return { status: 'malformed' }; }
  if (!record(parsed, ['edits']) || !Array.isArray(parsed.edits) || parsed.edits.length > 6) {
    return { status: 'malformed' };
  }
  if (parsed.edits.length === 0) return { status: 'no_edit' };
  const byPath = new Map<string, Edit[]>();
  for (const edit of parsed.edits) {
    if (!record(edit, ['path', 'before', 'after'])) return { status: 'malformed' };
    const { path, before, after } = edit;
    if (!isSafeRepoRelativePath(path) || !path.startsWith('src/') || !path.endsWith('.ts')
      || !validText(before) || !before || !validText(after)) return { status: 'malformed' };
    if (before === after) return { status: 'unchanged' };
    const source = files.get(path);
    if (source === undefined) return { status: 'missing_file' };
    const start = source.indexOf(before);
    if (start === -1) return { status: 'missing_match' };
    if (source.indexOf(before, start + 1) !== -1) return { status: 'ambiguous' };
    const edits = byPath.get(path) ?? [];
    edits.push({ start, end: start + before.length, after });
    byPath.set(path, edits);
  }
  const replacements: [string, string][] = [];
  for (const [path, edits] of byPath) {
    let text = files.get(path)!;
    let boundary = text.length;
    for (const { start, end, after } of edits.sort((a, b) => b.start - a.start)) {
      if (end > boundary) return { status: 'overlap' };
      text = text.slice(0, start) + after + text.slice(end);
      boundary = start;
    }
    if (text === files.get(path)) return { status: 'unchanged' };
    replacements.push([path, text]);
  }
  return { status: 'applicable', edits: parsed.edits.length, replacements };
}
