import { basename, extname, isAbsolute } from 'node:path';

const SAFE_PATH_SEGMENT = /^[A-Za-z0-9._@+][A-Za-z0-9._@+,-]*$/;

/**
 * Schema-v1 paths are portable POSIX-style repository-relative paths. The
 * intentionally conservative character set avoids quoted Git patch paths and
 * option-looking test targets until the runner grows a reviewed policy for them.
 */
export function isSafeRepoRelativePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return false;
  if (isAbsolute(value) || /^[A-Za-z]:/.test(value) || value.startsWith('//')) return false;
  if (value.includes('\\') || value.includes('\0') || /[\r\n\t]/.test(value)) return false;
  const segments = value.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return false;
  if (segments.some((segment) => segment.toLowerCase() === '.git')) return false;
  return segments.every((segment) => SAFE_PATH_SEGMENT.test(segment));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Fail-closed localization check shared by generators and schema validators. */
export function textMentionsRepoRelativePath(text: string, repoRelativePath: string): boolean {
  const lower = text.toLowerCase();
  const pathLower = repoRelativePath.toLowerCase();
  const base = basename(repoRelativePath);
  const baseLower = base.toLowerCase();
  const extension = extname(base);
  const baseNoExt = base.slice(0, base.length - extension.length).toLowerCase();
  const leadingStem = base.split('.', 1)[0].toLowerCase();

  if (lower.includes(pathLower) || lower.includes(baseLower)) return true;
  for (const stem of new Set([baseNoExt, leadingStem])) {
    if (stem.length >= 3 && new RegExp(`\\b${escapeRegExp(stem)}\\b`).test(lower)) return true;
  }
  return false;
}
