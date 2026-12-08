'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULTS,
  UsageError,
  parseArgs,
  parseDuration,
  resolvePassword,
  shouldPromptForPassword,
  missingRequiredFlags,
} = require('../src/args');

const REQUIRED = ['--host=smtp.example.com', '--sender=me@example.com', '--receiver=you@example.com'];

test('parses defaults', () => {
  const config = parseArgs(REQUIRED);
  assert.equal(config.host, 'smtp.example.com');
  assert.equal(config.port, 587);
  assert.equal(config.sender, 'me@example.com');
  assert.equal(config.receiver, 'you@example.com');
  assert.equal(config.timeoutMs, 10_000);
  assert.equal(config.starttls, true);
  assert.equal(config.tls, false);
  assert.equal(config.insecure, false);
  assert.equal(config.verbose, false);
  assert.equal(config.send, false);
  assert.equal(config.user, '');
  assert.equal(config.password, '');
  assert.equal(DEFAULTS.port, 587);
});

test('accepts Go single-dash flags and both value forms', () => {
  const config = parseArgs([
    '-smtphost', 'mail.example.com',
    '-port=2525',
    '--sender', 'me@example.com',
    '-recipient=you@example.com',
  ]);
  assert.equal(config.host, 'mail.example.com');
  assert.equal(config.port, 2525);
  assert.equal(config.sender, 'me@example.com');
  assert.equal(config.receiver, 'you@example.com');
});

test('later flags override earlier aliases', () => {
  const config = parseArgs([
    '--host=first.example.com',
    '--smtphost=second.example.com',
    '--sender=a@example.com',
    '--receiver=b@example.com',
  ]);
  assert.equal(config.host, 'second.example.com');
});

test('parses boolean flags and negations', () => {
  assert.equal(parseArgs([...REQUIRED, '--tls']).tls, true);
  assert.equal(parseArgs([...REQUIRED, '--tls=false']).tls, false);
  assert.equal(parseArgs([...REQUIRED, '--starttls=false']).starttls, false);
  assert.equal(parseArgs([...REQUIRED, '--no-starttls']).starttls, false);
  assert.equal(parseArgs([...REQUIRED, '--send', 'true']).send, true);
  assert.equal(parseArgs([...REQUIRED, '--verbose=0']).verbose, false);
  assert.equal(parseArgs([...REQUIRED, '--insecure']).insecure, true);
});

test('parses help and version flags', () => {
  assert.equal(parseArgs(['--help']).help, true);
  assert.equal(parseArgs(['-h']).help, true);
  assert.equal(parseArgs(['--version']).version, true);
  assert.equal(parseArgs(['-version']).version, true);
});

test('parses Go-style durations', () => {
  assert.equal(parseDuration('10s'), 10_000);
  assert.equal(parseDuration('500ms'), 500);
  assert.equal(parseDuration('1m'), 60_000);
  assert.equal(parseDuration('2'), 2_000);
  assert.equal(parseDuration('1.5s'), 1_500);
  assert.equal(parseDuration('1m30s'), 90_000);
  assert.equal(parseDuration('1h'), 3_600_000);
  assert.equal(parseDuration('250us'), 0.25);
});

test('rejects invalid durations', () => {
  for (const value of ['', '10x', '1.2.3s', '0', '-5s', '1h30']) {
    assert.throws(() => parseDuration(value), UsageError, `expected ${JSON.stringify(value)} to fail`);
  }
});

test('the timeout flag uses the duration parser', () => {
  assert.equal(parseArgs([...REQUIRED, '--timeout=500ms']).timeoutMs, 500);
  assert.equal(parseArgs([...REQUIRED, '--timeout', '1m']).timeoutMs, 60_000);
  assert.equal(parseArgs([...REQUIRED, '--timeout', '3']).timeoutMs, 3_000);
});

test('password precedence: flag beats the environment', () => {
  assert.equal(resolvePassword('from-flag', 'from-env'), 'from-flag');
  assert.equal(resolvePassword('', 'from-env'), 'from-env');
  assert.equal(resolvePassword('', ''), '');
  assert.equal(resolvePassword('', undefined), '');
});

test('prompts only for an interactive terminal with a user and no password', () => {
  assert.equal(shouldPromptForPassword({ isTTY: true, username: 'me', password: '' }), true);
  assert.equal(shouldPromptForPassword({ isTTY: false, username: 'me', password: '' }), false);
  assert.equal(shouldPromptForPassword({ isTTY: true, username: '', password: '' }), false);
  assert.equal(shouldPromptForPassword({ isTTY: true, username: 'me', password: 'set' }), false);
});

test('reports missing required flags in Go spelling', () => {
  assert.deepEqual(missingRequiredFlags(parseArgs([])), ['-smtphost', '-sender', '-receiver']);
  assert.deepEqual(missingRequiredFlags(parseArgs(['--host=x'])), ['-sender', '-receiver']);
});

test('rejects CR, LF and angle brackets in addresses', () => {
  for (const character of ['\r', '\n', '<', '>']) {
    assert.throws(
      () => parseArgs(['--host=smtp.example.com', `--sender=me${character}@example.com`, '--receiver=you@example.com']),
      /invalid --sender address/,
      `sender containing ${JSON.stringify(character)} should fail`,
    );
    assert.throws(
      () => parseArgs(['--host=smtp.example.com', '--sender=me@example.com', `--receiver=you${character}@example.com`]),
      /invalid --receiver address/,
      `receiver containing ${JSON.stringify(character)} should fail`,
    );
  }
});

test('rejects CR or LF in the host', () => {
  assert.throws(() => parseArgs(['--host=smtp\r\nexample.com', '--sender=a@x', '--receiver=b@y']), /invalid --host/);
});

test('rejects bad ports, unknown flags, missing values and stray arguments', () => {
  assert.throws(() => parseArgs([...REQUIRED, '--port=abc']), /invalid value/);
  assert.throws(() => parseArgs([...REQUIRED, '--port=70000']), /between 1 and 65535/);
  assert.throws(() => parseArgs([...REQUIRED, '--nope']), /not defined/);
  assert.throws(() => parseArgs([...REQUIRED, '--host']), /needs an argument/);
  assert.throws(() => parseArgs([...REQUIRED, 'stray']), /unexpected argument/);
  assert.throws(() => parseArgs([...REQUIRED, '--', 'stray']), /unexpected argument/);
});
