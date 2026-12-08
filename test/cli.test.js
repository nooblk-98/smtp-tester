'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const { createFakeServer } = require('./helpers/fake-smtp-server');

const CLI = path.join(__dirname, '..', 'cli', 'smtp-tester.js');

function runCli(arguments_, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...arguments_], {
      env: { ...process.env, SMTP_PASSWORD: '', ...options.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
}

test('--version prints the package version and exits 0', async () => {
  const result = await runCli(['--version']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^smtp-tester \d+\.\d+\.\d+\n$/);
});

test('--help prints usage to stdout and exits 0', async () => {
  const result = await runCli(['--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage:\n  smtp-tester --smtphost=/);
  assert.match(result.stdout, /--starttls/);
});

test('missing required flags print usage and exit 2', async () => {
  const result = await runCli([]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Missing required flag\(s\): -smtphost, -sender, -receiver/);
  assert.match(result.stderr, /Usage:/);
});

test('a bad flag prints usage and exits 2', async () => {
  const result = await runCli(['--nope']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /flag provided but not defined: -nope/);
  assert.match(result.stderr, /Usage:/);
});

test('an injected sender address exits 2 before connecting', async () => {
  const result = await runCli([
    '--host=127.0.0.1',
    '--sender=me@example.com\r\nRCPT TO:<attacker@example.com>',
    '--receiver=you@example.com',
  ]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /invalid --sender address: must not contain CR, LF, "<" or ">"/);
});

test('defaults to requiring STARTTLS and fails before mail commands', async () => {
  const fake = createFakeServer({
    ehlo: ['250-fake greets you', '250 SIZE 1024'],
  });
  const port = await fake.listen();

  try {
    const result = await runCli([
      '--host=127.0.0.1',
      `--port=${port}`,
      '--sender=me@example.com',
      '--receiver=you@example.com',
    ]);

    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /\u274c FAILED: STARTTLS failed: server does not advertise STARTTLS; refusing to continue in plaintext/,
    );
    assert.ok(!fake.commands.some((command) => command.startsWith('MAIL FROM:')));
  } finally {
    await fake.close();
  }
});

test('runs a full handshake against a local fake server', async () => {
  const fake = createFakeServer({
    ehlo: ['250-fake greets you', '250 SIZE 1024'],
  });
  const port = await fake.listen();

  try {
    const result = await runCli([
      '--host=127.0.0.1',
      `--port=${port}`,
      '--sender=me@example.com',
      '--receiver=you@example.com',
      '--no-starttls',
    ]);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`Connecting to 127\\.0\\.0\\.1:${port} \\.\\.\\.`));
    assert.match(result.stdout, /\u2705 SUCCESS: SMTP server accepted the full handshake\./);
    assert.ok(fake.commands.includes('RSET'));
  } finally {
    await fake.close();
  }
});

test('--send reports the delivered test email', async () => {
  const fake = createFakeServer({
    ehlo: ['250-fake greets you', '250 SIZE 1024'],
  });
  const port = await fake.listen();

  try {
    const result = await runCli([
      '--host=127.0.0.1',
      `--port=${port}`,
      '--sender=me@example.com',
      '--receiver=you@example.com',
      '--send',
      '--starttls=false',
    ]);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /\u2705 SUCCESS: test email sent to you@example\.com\./);
    assert.equal(fake.messages.length, 1);
  } finally {
    await fake.close();
  }
});

test('authentication succeeds but the password never appears in output', async () => {
  const fake = createFakeServer({
    ehlo: ['250-fake greets you', '250-AUTH PLAIN LOGIN', '250 SIZE 1024'],
  });
  const port = await fake.listen();

  try {
    const result = await runCli([
      '--host=127.0.0.1',
      `--port=${port}`,
      '--sender=me@example.com',
      '--receiver=you@example.com',
      '--user=me',
      '--password=super-secret-password',
      '--insecure',
      '--verbose',
      '--no-starttls',
    ]);

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /\u2192 Authenticating as me/);
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /super-secret-password/);
  } finally {
    await fake.close();
  }
});

test('an SMTP failure exits 1 and names the failing step', async () => {
  const fake = createFakeServer({
    ehlo: ['250-fake greets you', '250 SIZE 1024'],
    rcpt: '550 5.1.1 Recipient address rejected\r\n',
  });
  const port = await fake.listen();

  try {
    const result = await runCli([
      '--host=127.0.0.1',
      `--port=${port}`,
      '--sender=me@example.com',
      '--receiver=you@example.com',
      '--no-starttls',
    ]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /\u274c FAILED: RCPT TO failed: 550 5\.1\.1/);
  } finally {
    await fake.close();
  }
});
