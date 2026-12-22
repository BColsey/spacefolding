// tsc leaves files behind when a module is moved or deleted. They can
// otherwise ship in the package and change the benchmark runtime digest.
import { lstatSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const stat = path => lstatSync(path, { throwIfNoEntry: false });

function prune(directory, sources) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const name = entry.name;
    const file = join(directory, name);
    if (entry.isDirectory()) {
      prune(file, join(sources, name));
      continue;
    }
    if (!entry.isFile() || !/\.(?:js|d\.ts)$/.test(name)) continue;
    const source = join(sources, name.replace(/\.(?:js|d\.ts)$/, '.ts'));
    const map = file + '.map';
    if (stat(source) || !stat(map)?.isFile()) continue;

    // Only remove a matched pair for this exact missing source. Leave
    // unrelated files, symlinks and unrecognized source maps alone.
    let info;
    try {
      info = JSON.parse(readFileSync(map, 'utf8'));
    } catch (error) {
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    const expected = relative(directory, source).split(sep).join('/');
    if (info?.version !== 3 || info.file !== name || info.sourceRoot !== '' ||
        !Array.isArray(info.sources) || info.sources.length !== 1 || info.sources[0] !== expected) continue;
    if (!readFileSync(file, 'utf8').trimEnd().endsWith('//# sourceMappingURL=' + name + '.map')) continue;
    unlinkSync(file);
    unlinkSync(map);
  }
}

const dist = join(root, 'dist');
if (stat(dist)?.isDirectory() && stat(join(root, 'src'))?.isDirectory()) {
  prune(dist, join(root, 'src'));
}
