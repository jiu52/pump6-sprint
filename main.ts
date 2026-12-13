// Entry point for the Pump.fun six-hour paper sprint replay.
// The harness speaks JSON lines on stdin/stdout; nothing else is read.
import { createInterface } from 'node:readline';
import { createStrategy } from './strategy.ts';

const lines = createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
  terminal: false,
});

let decide = null;

for await (const line of lines) {
  const msg = JSON.parse(line);
  if (msg.type === 'done') break;
  if (msg.type === 'hello') {
    if (decide || msg.protocol !== 'agent-fun/replay/v2') {
      throw new Error('bad handshake');
    }
    decide = createStrategy(msg);
    continue;
  }
  if (!decide || msg.type !== 'batch') throw new Error('expected batch');
  const orders = decide(msg);
  process.stdout.write(
    JSON.stringify({ type: 'reply', seq: msg.seq, orders }) + '\n',
  );
}
