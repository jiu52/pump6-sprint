// Pump.fun 6h Paper Sprint entry point: the local replay protocol only.
import { createInterface } from 'node:readline';
import { createStrategy } from './strategy.ts';

const lines = createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
  terminal: false,
});

let step;
for await (const line of lines) {
  const message = JSON.parse(line);
  if (message.type === 'done') break;
  if (message.type === 'hello') {
    if (step || message.protocol !== 'agent-fun/replay/v2') {
      throw Error('Unexpected handshake');
    }
    step = createStrategy(message);
    continue;
  }
  if (!step || message.type !== 'batch') throw Error('Expected a batch');
  const orders = step(message);
  const reply = { type: 'reply', seq: message.seq, orders };
  process.stdout.write(JSON.stringify(reply) + '\n');
}

// One reply per batch, carrying the batch's sequence number; a done
// message ends the process with nothing left outstanding.
