import { readFile } from 'node:fs/promises';
import { inspectLegacy } from '../data/legacy.mjs';
const batch = JSON.parse(
  await readFile(process.argv[2] ?? new URL('./legacy.json', import.meta.url), 'utf8'),
);
console.log(JSON.stringify(inspectLegacy(batch), null, 2));
