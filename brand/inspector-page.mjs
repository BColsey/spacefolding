// Refresh the favicon and palette without replacing any inspector controls or scripts.
// The server reads the original fonts and living mark when it first serves the page.
//
//   node brand/inspector-page.mjs           # update the generated head in src/web/server.ts
//   node brand/inspector-page.mjs --check   # fail on drift without writing anything

import * as NodeFS from 'node:fs';
import * as NodePath from 'node:path';

const root = NodePath.resolve(import.meta.dirname, '..');
const brand = NodePath.join(root, 'brand');
const target = NodePath.join(root, 'src', 'web', 'server.ts');
const tokens = JSON.parse(NodeFS.readFileSync(NodePath.join(brand, 'colour', 'tokens.json'), 'utf8'));
const t = (name) => tokens[name].value;

// The favicon is brand/icon.svg, URL-encoded so it can be a data URI. '#' and '%' are the only characters
// in it that need escaping beyond the usual <>"; spaces and quotes are encoded for safety.
const icon = `data:image/svg+xml,${NodeFS.readFileSync(NodePath.join(brand, 'icon.svg'), 'utf8').trim()
  .replace(/%/g, '%25').replace(/#/g, '%23').replace(/"/g, '%22').replace(/</g, '%3C').replace(/>/g, '%3E').replace(/\s+/g, '%20')}`;

const head = `<link rel="icon" type="image/svg+xml" href="${icon}">
<meta name="theme-color" content="${t('field')}">
<style>
:root{--bg:${t('field')};--tile:${t('tile')};--border:${t('border')};--fg:${t('starlight')};--lavender:${t('lavender')};--blue:${t('blue')};--accent:${t('accent')};--accent-hover:${t('accent-hover')};--muted:${t('muted')};--hot:#FF5A4E;--warm:#FFB020;--cold:#33A9FF;--compressed:#FF4FA3}`;
if (/[`]|\$\{/.test(head)) throw new Error('Brand data is unsafe for a TypeScript template literal');

const src = NodeFS.readFileSync(target, 'utf8');
const start = src.indexOf('<link rel="icon"');
const end = src.indexOf('\n', src.indexOf(':root{', start));
if (start < 0 || end <= start || !src.slice(start, end).includes('\n:root{')) {
  throw new Error('Generated inspector head not found in ' + target);
}
const next = src.slice(0, start) + head + src.slice(end);
if (process.argv.includes('--check')) {
  if (src !== next) {
    console.error('The inspector favicon or palette differs from brand/. Run node brand/inspector-page.mjs');
    process.exit(1);
  }
  console.log('The inspector favicon and palette match brand/.');
} else if (src !== next) {
  NodeFS.writeFileSync(target, next);
  console.log('Updated the inspector favicon and palette.');
}
