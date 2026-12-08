'use strict';

// Read a password without echoing it. Raw mode is only entered for a real
// TTY, and restored on every exit path so the terminal is left usable.
function promptPassword({ input = process.stdin, output = process.stderr, prompt = 'Password: ' } = {}) {
  return new Promise((resolve, reject) => {
    if (!input.isTTY || typeof input.setRawMode !== 'function') {
      reject(new Error('cannot prompt for a password without an interactive terminal'));
      return;
    }

    let value = '';
    let settled = false;
    const wasRaw = Boolean(input.isRaw);

    const cleanup = () => {
      input.removeListener('data', onData);
      try {
        input.setRawMode(wasRaw);
      } catch {
        // The TTY may already be gone.
      }
      input.pause();
    };

    const finish = (error) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      output.write('\n');
      if (error) {
        reject(error);
      } else {
        resolve(value);
      }
    };

    const onData = (chunk) => {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      for (const character of text) {
        if (character === '\u0003') {
          finish(new Error('password prompt cancelled'));
          return;
        }
        if (character === '\u0004') {
          // Ctrl+D on an empty line cancels, matching the usual shell
          // behaviour; with text already entered it submits the value.
          if (value === '') {
            finish(new Error('password prompt cancelled'));
          } else {
            finish();
          }
          return;
        }
        if (character === '\r' || character === '\n') {
          finish();
          return;
        }
        if (character === '\u007f' || character === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        value += character;
      }
    };

    output.write(prompt);
    input.setRawMode(true);
    input.resume();
    input.on('data', onData);
  });
}

module.exports = { promptPassword };
