export async function hiddenPassword(prompt) {
  if (!process.stdin.isTTY) throw new Error('A terminal is required to enter a new password securely');

  process.stdout.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.resume();

  return new Promise((resolve, reject) => {
    let value = '';
    const done = () => {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.off('data', read);
      process.stdout.write('\n');
    };
    const read = chunk => {
      for (const character of chunk.toString()) {
        if (character === '\u0003') {
          done();
          reject(new Error('Cancelled'));
          return;
        }
        if (character === '\r' || character === '\n') {
          done();
          resolve(value);
          return;
        }
        if (character === '\u007f' || character === '\b') value = value.slice(0, -1);
        else if (character >= ' ') value += character;
      }
    };
    process.stdin.on('data', read);
  });
}
