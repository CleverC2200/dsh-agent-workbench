import { readFile as readSourceFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export * from 'node:fs/promises';
const local = resolve(import.meta.dirname, '../../lib');
const prepared = process.env.WORKBENCH_BROWSER_ASSET_ROOT;
const output = prepared ? resolve(prepared, 'lib') : local;

export function assetPath(relative) {
  const target = resolve(output, relative);
  if (!target.startsWith(output + sep)) throw Error('PREPARED_ASSET_SCOPE_REQUIRED');
  return target;
}

export const assetUrl = (file) => pathToFileURL(assetPath(file) + (file.endsWith('/') ? sep : ''));

export function readFile(path, options) {
  if (path instanceof URL && path.protocol === 'file:') path = fileURLToPath(path);
  if (typeof path === 'string') {
    const normalized = path.replaceAll('\\', '/');
    if (normalized.startsWith('lib/')) path = assetPath(normalized.slice(4));
    else if (path.startsWith(local + sep)) path = assetPath(path.slice(local.length + 1));
  }
  return readSourceFile(path, options);
}
