import { performance } from 'node:perf_hooks';
import { mkdir, writeFile } from 'node:fs/promises';
import { cpus, platform, arch } from 'node:os';
export const round = (v) => Math.round(v * 1000) / 1000;
export async function measure(fn, check) {
  const run = async () => {
    const t0 = performance.now();
    const r = await fn();
    const dt = performance.now() - t0;
    check(r);
    return dt;
  };
  for (let j = 0; j < 3; j++) await run();
  const samples = [];
  for (let j = 0; j < 21; j++) samples.push(await run());
  const sorted = samples.slice().sort((a, b) => a - b);
  return {
    median_ms: round(sorted[10]),
    p95_ms: round(sorted[19]),
    samples_ms: samples.map(round),
  };
}
export async function save(name, data) {
  await mkdir('results', { recursive: true });
  const run = {
    node: process.version,
    platform: platform() + ' ' + arch(),
    logical_cpus: cpus().length,
    warmup: 3,
    iterations: 21,
    recorded: new Date().toISOString(),
    ...data,
  };
  await writeFile('results/' + name + '.json', JSON.stringify(run, null, 2) + '\n');
}
