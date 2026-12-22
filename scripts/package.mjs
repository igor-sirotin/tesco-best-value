#!/usr/bin/env node
// Builds dist/<name>-<version>.zip for the Chrome Web Store from an allowlist,
// after checking that package.json and manifest.json agree on the version.
// With a tag argument (e.g. v1.2.3) it also checks the tag matches.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const FILES = ['manifest.json', 'src', 'icons', 'LICENSE'];

const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const fail = (msg) => { console.error(msg); process.exit(1); };
if (manifest.version !== pkg.version) fail(`manifest.json ${manifest.version} != package.json ${pkg.version}`);
const tag = process.argv[2];
if (tag && tag !== `v${manifest.version}`) fail(`tag ${tag} != manifest version v${manifest.version}`);

const out = path.join(root, 'dist', `${pkg.name}-${manifest.version}.zip`);
mkdirSync(path.dirname(out), { recursive: true });
rmSync(out, { force: true });
// -X: no extra file attributes, so the zip only changes when the files do.
execFileSync('zip', ['-qrX', out, ...FILES], { cwd: root, stdio: 'inherit' });
console.log(out);
