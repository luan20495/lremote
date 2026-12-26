/** Reads a line without showing it. From a pipe it takes the next line, so that scripts and tests can answer. */
import { createInterface } from 'node:readline';

let lines;
export async function askSecret(question) {
  if (!process.stdin.isTTY) {
    lines ??= createInterface({ input: process.stdin })[Symbol.asyncIterator]();
    return (await lines.next()).value ?? '';
  }
  process.stdout.write(question);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding('utf8');
  return new Promise((done) => {
    let text = '';
    const take = (keys) => {
      for (const k of keys) {
        if (k === '\u0003') process.exit(130);
        if (k === '\r' || k === '\n') {
          process.stdin.off('data', take);
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdout.write('\n');
          return done(text);
        }
        text = k === '\u007f' || k === '\b' ? text.slice(0, -1) : text + k;
      }
    };
    process.stdin.on('data', take);
  });
}
