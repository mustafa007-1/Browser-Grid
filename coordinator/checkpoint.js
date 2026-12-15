// Periodic checkpoints: the job, its completed unit ranges and the partial output, written
// atomically (temp file + rename) so a restarted coordinator can resume where it stopped.
import { mkdirSync, writeFileSync, renameSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export function saveCheckpoint(dir, { job, cfg, label, doneRanges, buffer }) {
  mkdirSync(dir, { recursive: true });
  const base = join(dir, 'current');
  writeFileSync(`${base}.bin.tmp`, buffer);
  renameSync(`${base}.bin.tmp`, `${base}.bin`);
  const meta = { version: 1, savedAt: new Date().toISOString(), job, cfg, label, doneRanges };
  writeFileSync(`${base}.json.tmp`, JSON.stringify(meta));
  renameSync(`${base}.json.tmp`, `${base}.json`);
}

export function loadCheckpoint(dir) {
  const base = join(dir, 'current');
  if (!existsSync(`${base}.json`) || !existsSync(`${base}.bin`)) return null;
  const meta = JSON.parse(readFileSync(`${base}.json`, 'utf8'));
  const buffer = new Uint8Array(readFileSync(`${base}.bin`));
  return { ...meta, buffer };
}
