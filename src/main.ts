#!/usr/bin/env node

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildCLI } from './cli/index.js';

export function normalizeArgsForDefaultCommand(args: string[]): string[] {
  return args.length === 0 ? ['serve'] : [...args];
}

export function isMainEntryPath(entry: string | undefined, moduleUrl: string = import.meta.url): boolean {
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

function isMainEntry(): boolean {
  return isMainEntryPath(process.argv[1]);
}

if (isMainEntry()) {
  const program = buildCLI();
  program.parse(normalizeArgsForDefaultCommand(process.argv.slice(2)), { from: 'user' });
}
