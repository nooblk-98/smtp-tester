'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { promptPassword } = require('../src/prompt');

class FakeTTY extends EventEmitter {
  constructor() {
    super();
    this.isTTY = true;
    this.isRaw = false;
    this.rawModeCalls = [];
    this.paused = false;
    this.resumed = false;
  }

  setRawMode(value) {
    this.isRaw = value;
    this.rawModeCalls.push(value);
  }

  pause() {
    this.paused = true;
  }

  resume() {
    this.resumed = true;
  }
}

function fakeOutput() {
  return {
    text: '',
    write(chunk) {
      this.text += chunk;
    },
  };
}

test('reads a hidden password and restores the terminal', async () => {
  const input = new FakeTTY();
  const output = fakeOutput();
  const pending = promptPassword({ input, output });

  input.emit('data', Buffer.from('sec'));
  input.emit('data', Buffer.from('ret\r'));
  const password = await pending;

  assert.equal(password, 'secret');
  assert.equal(input.isRaw, false);
  assert.deepEqual(input.rawModeCalls, [true, false]);
  assert.equal(input.paused, true);
  assert.ok(input.resumed);
  assert.doesNotMatch(output.text, /secret/);
  assert.equal(output.text, 'Password: \n');
});

test('supports backspace without echoing the hidden characters', async () => {
  const input = new FakeTTY();
  const output = fakeOutput();
  const pending = promptPassword({ input, output });

  input.emit('data', Buffer.from('secrett\u007ft'));
  input.emit('data', Buffer.from('\r'));
  const password = await pending;

  assert.equal(password, 'secrett');
  assert.doesNotMatch(output.text, /secrett/);
});

test('Ctrl+C cancels the prompt and restores the terminal', async () => {
  const input = new FakeTTY();
  const output = fakeOutput();
  const pending = promptPassword({ input, output });

  input.emit('data', Buffer.from('\u0003'));

  await assert.rejects(pending, /password prompt cancelled/);
  assert.equal(input.isRaw, false);
  assert.equal(input.paused, true);
});

test('Ctrl+D on an empty line cancels the prompt like Ctrl+C', async () => {
  const input = new FakeTTY();
  const output = fakeOutput();
  const pending = promptPassword({ input, output });

  input.emit('data', Buffer.from('\u0004'));

  await assert.rejects(pending, /password prompt cancelled/);
  assert.equal(input.isRaw, false);
  assert.equal(input.paused, true);
});

test('Ctrl+D after typing submits the value like Enter', async () => {
  const input = new FakeTTY();
  const output = fakeOutput();
  const pending = promptPassword({ input, output });

  input.emit('data', Buffer.from('secret'));
  input.emit('data', Buffer.from('\u0004'));
  const password = await pending;

  assert.equal(password, 'secret');
  assert.equal(input.isRaw, false);
  assert.equal(input.paused, true);
});

test('refuses to prompt without a TTY', async () => {
  const input = new FakeTTY();
  input.isTTY = false;

  await assert.rejects(
    promptPassword({ input, output: fakeOutput() }),
    /without an interactive terminal/,
  );
});
