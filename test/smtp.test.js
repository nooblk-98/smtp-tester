'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeServer } = require('./helpers/fake-smtp-server');
const {
  buildTestMessage,
  dotStuff,
  formatAddress,
  run,
} = require('../src/smtp');

function baseConfig(port, overrides = {}) {
  return {
    host: '127.0.0.1',
    port,
    sender: 'me@example.com',
    receiver: 'you@example.com',
    user: '',
    password: '',
    timeoutMs: 1_000,
    tls: false,
    starttls: false,
    insecure: false,
    verbose: false,
    send: false,
    ...overrides,
  };
}

async function withServer(options, callback) {
  const fake = createFakeServer(options);
  const port = await fake.listen();
  try {
    return await callback({ ...fake, port });
  } finally {
    await fake.close();
  }
}

test('happy path performs the handshake and ends with RSET', async () => {
  await withServer({}, async ({ port, commands, messages }) => {
    const output = [];
    await run(baseConfig(port), { write: (text) => output.push(text) });

    assert.ok(commands.some((command) => command === 'EHLO smtp-tester'));
    assert.ok(commands.includes('MAIL FROM:<me@example.com>'));
    assert.ok(commands.includes('RCPT TO:<you@example.com>'));
    assert.ok(commands.includes('RSET'));
    assert.ok(commands.includes('QUIT'));
    assert.ok(!commands.includes('DATA'));
    assert.equal(messages.length, 0);
    assert.match(output.join(''), /^Connecting to 127\.0\.0\.1:\d+ \.\.\.\n/);
  });
});

test('--send transmits a CRLF test message with DATA', async () => {
  await withServer({}, async ({ port, commands, messages }) => {
    await run(baseConfig(port, { send: true }), { write: () => {} });

    assert.equal(messages.length, 1);
    assert.match(messages[0], /^From: me@example\.com\r\nTo: you@example\.com\r\nSubject: smtp-tester test email\r\n/);
    assert.match(messages[0], /\r\nDate: .+\r\nMessage-ID: <\d+@smtp-tester>\r\n/);
    assert.match(messages[0], /\r\n\r\nThis is a test email sent by smtp-tester to verify SMTP connectivity\.\r\n$/);
    assert.ok(commands.includes('DATA'));
    assert.ok(!commands.includes('RSET'));
  });
});

test('multiline EHLO replies are parsed and AUTH PLAIN is used', async () => {
  await withServer({
    ehlo: ['250-fake greets you', '250-AUTH PLAIN LOGIN', '250 SIZE 1024'],
  }, async ({ port, commands }) => {
    await run(baseConfig(port, { user: 'me', password: 'secret', insecure: true }), { write: () => {} });

    assert.ok(commands.some((command) => command.startsWith('AUTH PLAIN ')));
    assert.ok(!commands.includes('AUTH LOGIN'));
  });
});

test('falls back to AUTH LOGIN when only LOGIN is advertised', async () => {
  await withServer({
    ehlo: ['250-fake greets you', '250-AUTH LOGIN', '250 SIZE 1024'],
  }, async ({ port, commands }) => {
    await run(baseConfig(port, { user: 'me', password: 'secret', insecure: true }), { write: () => {} });

    assert.ok(commands.includes('AUTH LOGIN'));
    assert.ok(commands.includes(Buffer.from('me').toString('base64')));
    assert.ok(commands.includes(Buffer.from('secret').toString('base64')));
  });
});

test('AUTH failure names the AUTH step and keeps the server reply', async () => {
  await withServer({
    ehlo: ['250-fake greets you', '250-AUTH PLAIN LOGIN', '250 SIZE 1024'],
    authFailure: true,
  }, async ({ port }) => {
    await assert.rejects(
      run(baseConfig(port, { user: 'me', password: 'secret', insecure: true }), { write: () => {} }),
      /AUTH failed: 535 5\.7\.8/,
    );
  });
});

test('refuses to send credentials over plaintext unless --insecure is set', async () => {
  await withServer({
    ehlo: ['250-fake greets you', '250-AUTH PLAIN LOGIN', '250 SIZE 1024'],
  }, async ({ port, commands }) => {
    await assert.rejects(
      run(baseConfig(port, { user: 'me', password: 'secret' }), { write: () => {} }),
      /AUTH failed: refusing to send credentials over an unencrypted connection/,
    );
    assert.ok(!commands.some((command) => command.startsWith('AUTH')));
  });
});

test('RCPT rejection names the RCPT TO step', async () => {
  await withServer({
    rcpt: '550 5.1.1 <you@example.com>: Recipient address rejected\r\n',
  }, async ({ port }) => {
    await assert.rejects(
      run(baseConfig(port), { write: () => {} }),
      /RCPT TO failed: 550 5\.1\.1/,
    );
  });
});

test('falls back to HELO when EHLO is rejected', async () => {
  const server = require('node:net').createServer((socket) => {
    socket.setEncoding('utf8');
    socket.write('220 fake\r\n');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      for (;;) {
        const newline = buffer.indexOf('\r\n');
        if (newline === -1) {
          break;
        }
        const line = buffer.slice(0, newline).toUpperCase();
        buffer = buffer.slice(newline + 2);
        if (line.startsWith('EHLO')) {
          socket.write('502 5.5.1 EHLO not supported\r\n');
        } else if (line.startsWith('HELO')) {
          socket.write('250 hello\r\n');
        } else if (line.startsWith('MAIL FROM:')) {
          socket.write('250 ok\r\n');
        } else if (line.startsWith('RCPT TO:')) {
          socket.write('250 ok\r\n');
        } else if (line === 'RSET') {
          socket.write('250 reset\r\n');
        } else if (line === 'QUIT') {
          socket.write('221 bye\r\n');
          socket.end();
        }
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  try {
    await run(baseConfig(server.address().port), { write: () => {} });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('STARTTLS rejection names the STARTTLS step', async () => {
  await withServer({
    ehlo: ['250-fake greets you', '250-STARTTLS', '250 SIZE 1024'],
  }, async ({ port }) => {
    await assert.rejects(
      run(baseConfig(port, { starttls: true }), { write: () => {} }),
      /STARTTLS failed: 454 4\.7\.0/,
    );
  });
});

test('STARTTLS rejects plaintext bytes injected after the 220 reply', async () => {
  await withServer({
    ehlo: ['250-fake greets you', '250-STARTTLS', '250 SIZE 1024'],
    starttlsReply: '220 2.0.0 Ready to start TLS\r\n',
    starttlsExtra: '250 injected greeting\r\n',
  }, async ({ port, commands }) => {
    await assert.rejects(
      run(baseConfig(port, { starttls: true }), { write: () => {} }),
      (error) => {
        assert.equal(error.message, 'STARTTLS failed: server sent data after the STARTTLS reply');
        return true;
      },
    );
    assert.ok(!commands.some((command) => command.startsWith('AUTH')));
    assert.ok(!commands.some((command) => command.startsWith('MAIL FROM:')));
  });
});

test('STARTTLS fails closed when the server does not advertise it', async () => {
  await withServer({}, async ({ port, commands }) => {
    await assert.rejects(
      run(baseConfig(port, { starttls: true }), { write: () => {} }),
      /STARTTLS failed: server does not advertise STARTTLS; refusing to continue in plaintext/,
    );
    assert.ok(!commands.includes('RSET'));
    assert.ok(!commands.some((command) => command.startsWith('MAIL FROM:')));
  });
});

test('STARTTLS fails before AUTH even with --insecure', async () => {
  await withServer({}, async ({ port, commands }) => {
    await assert.rejects(
      run(baseConfig(port, {
        starttls: true,
        user: 'me',
        password: 'secret',
        insecure: true,
      }), { write: () => {} }),
      /STARTTLS failed: server does not advertise STARTTLS/,
    );
    assert.ok(!commands.some((command) => command.startsWith('AUTH')));
  });
});

test('explicit --no-starttls allows the plaintext handshake', async () => {
  await withServer({}, async ({ port, commands }) => {
    await run(baseConfig(port, { starttls: false }), { write: () => {} });

    assert.ok(commands.includes('RSET'));
    assert.ok(commands.includes('QUIT'));
  });
});

test('a silent server produces a timeout naming the greeting step', async () => {
  await withServer({ silent: true }, async ({ port }) => {
    await assert.rejects(
      run(baseConfig(port, { timeoutMs: 50 }), { write: () => {} }),
      /greeting failed: timed out after 50ms/,
    );
  });
});

test('a rejected greeting is reported with its reply', async () => {
  await withServer({ greeting: '554 5.3.2 Service unavailable\r\n' }, async ({ port }) => {
    await assert.rejects(
      run(baseConfig(port), { write: () => {} }),
      /greeting failed: 554 5\.3\.2/,
    );
  });
});

test('redacts the base64 AUTH token but leaves a very short password alone', async () => {
  const password = 'ab';
  const token = Buffer.from(`\u0000me\u0000${password}`, 'utf8').toString('base64');

  await withServer({
    ehlo: ['250-fake greets you', '250-AUTH PLAIN LOGIN', '250 SIZE 1024'],
    authFailure: true,
    authFailureReply: `535 5.7.8 rejected ${token} for user ${password}\r\n`,
  }, async ({ port }) => {
    await assert.rejects(
      run(baseConfig(port, { user: 'me', password, insecure: true }), { write: () => {} }),
      (error) => {
        assert.ok(!error.message.includes(token), 'base64 token must be redacted');
        assert.match(error.message, /\[redacted\]/);
        assert.match(error.message, /for user ab/);
        return true;
      },
    );
  });
});

test('redacts a plaintext password of four characters or more', async () => {
  await withServer({
    ehlo: ['250-fake greets you', '250-AUTH PLAIN LOGIN', '250 SIZE 1024'],
    authFailure: true,
    authFailureReply: '535 5.7.8 rejected password hunter2\r\n',
  }, async ({ port }) => {
    await assert.rejects(
      run(baseConfig(port, { user: 'me', password: 'hunter2', insecure: true }), { write: () => {} }),
      (error) => {
        assert.doesNotMatch(error.message, /hunter2/);
        assert.match(error.message, /password \[redacted\]/);
        return true;
      },
    );
  });
});

test('verbose output never prints the password', async () => {
  await withServer({
    ehlo: ['250-fake greets you', '250-AUTH PLAIN LOGIN', '250 SIZE 1024'],
  }, async ({ port }) => {
    const output = [];
    await run(baseConfig(port, {
      user: 'me',
      password: 'super-secret-password',
      insecure: true,
      verbose: true,
    }), { write: (text) => output.push(text) });

    const printed = output.join('');
    assert.match(printed, /\u2192 Authenticating as me/);
    assert.doesNotMatch(printed, /super-secret-password/);
  });
});

test('buildTestMessage uses CRLF everywhere and dotStuff protects leading dots', () => {
  const fixed = new Date('2026-12-08T10:00:00Z');
  const message = buildTestMessage('a@example.com', 'b@example.com', fixed);
  assert.ok(message.includes('\r\nSubject: smtp-tester test email\r\n'));
  assert.ok(!/[^\r]\n/.test(message));
  assert.equal(dotStuff('a\r\n.b\r\n..c\r\n'), 'a\r\n..b\r\n...c\r\n');
});

test('formatAddress brackets IPv6 hosts', () => {
  assert.equal(formatAddress('smtp.example.com', 587), 'smtp.example.com:587');
  assert.equal(formatAddress('::1', 25), '[::1]:25');
});
