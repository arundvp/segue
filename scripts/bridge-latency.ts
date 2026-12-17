import type { AddressInfo } from 'node:net';
import { createApp } from '../server/index.ts';
import { buildBridgePrompt } from '../src/planner.ts';

const RUNS = 20;
const prompt = buildBridgePrompt(
  ['So the coffee machine broke this morning.'],
  'What we cut',
);

const server = createApp().listen(0, '127.0.0.1');
await new Promise<void>((resolve) => server.once('listening', () => resolve()));
const { port } = server.address() as AddressInfo;
const rows: Array<{ model: string; ttftMs: number; totalMs: number }> = [];

for (let i = 0; i < RUNS; i += 1) {
  const response = await fetch('http://127.0.0.1:' + port + '/plan', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(process.env.ACCESS_CODE ? { 'x-access-code': process.env.ACCESS_CODE } : {}),
    },
    body: JSON.stringify({ prompt, reasoning_effort: 'none', max_tokens: 120 }),
  });
  if (!response.ok) {
    console.error('call ' + (i + 1) + ' failed ' + response.status + ': ' + (await response.text()));
    continue;
  }
  const data = (await response.json()) as { model: string; ttftMs: number; totalMs: number };
  rows.push(data);
  console.log(
    String(i + 1).padStart(2) + '. ' + data.model.padEnd(38) +
      ' ttft=' + String(data.ttftMs).padStart(5) + 'ms' +
      ' total=' + String(data.totalMs).padStart(5) + 'ms',
  );
}
server.close();

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};
const ttfts = rows.map((row) => row.ttftMs);
const totals = rows.map((row) => row.totalMs);
const models = new Map<string, number>();
for (const row of rows) models.set(row.model, (models.get(row.model) ?? 0) + 1);

console.log('');
console.log('calls ok: ' + rows.length + '/' + RUNS);
console.log('ttft  median ' + median(ttfts) + 'ms  slowest ' + Math.max(...ttfts) + 'ms  fastest ' + Math.min(...ttfts) + 'ms');
console.log('total median ' + median(totals) + 'ms  slowest ' + Math.max(...totals) + 'ms  fastest ' + Math.min(...totals) + 'ms');
console.log('models: ' + [...models.entries()].map(([name, count]) => name + ' x' + count).join(', '));
