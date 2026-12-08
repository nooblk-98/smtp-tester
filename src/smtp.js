'use strict';

const net = require('node:net');
const tls = require('node:tls');

const MAX_REPLY_LINES = 100;

function formatAddress(host, port) {
  if (host.includes(':') && !host.startsWith('[')) {
    return `[${host}]:${port}`;
  }
  return `${host}:${port}`;
}

function formatTimeout(milliseconds) {
  if (milliseconds >= 1000 && Number.isInteger(milliseconds / 1000)) {
    return `${milliseconds / 1000}s`;
  }
  return `${milliseconds}ms`;
}

// A line-oriented SMTP reader. The same object survives a STARTTLS upgrade:
// detach() hands the underlying socket to a new Connection built around the
// TLS socket. Plaintext bytes still buffered at that point are rejected, never
// carried into the TLS session.
class Connection {
  constructor(socket, { timeoutMs, secure = false }) {
    this.socket = socket;
    this.timeoutMs = timeoutMs;
    this.secure = secure;
    this.buffer = '';
    this.waiters = [];
    this.error = null;
    this.closed = false;

    this.onData = (chunk) => {
      this.buffer += chunk;
      this.pump();
    };
    this.onError = (error) => {
      this.error = error;
      this.pump();
    };
    this.onClose = () => {
      this.closed = true;
      this.pump();
    };

    socket.setEncoding('utf8');
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('end', this.onClose);
    socket.on('close', this.onClose);
    socket.resume();
    this.pump();
  }

  pump() {
    while (this.waiters.length > 0) {
      const newline = this.buffer.indexOf('\n');
      if (newline === -1) {
        break;
      }
      const line = this.buffer.slice(0, newline).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newline + 1);
      const waiter = this.waiters.shift();
      clearTimeout(waiter.timer);
      waiter.resolve(line);
    }

    if (this.waiters.length === 0 || this.buffer.includes('\n')) {
      return;
    }

    if (this.error) {
      const error = this.error;
      this.error = null;
      this.rejectWaiters(error);
    } else if (this.closed) {
      this.rejectWaiters(new Error('connection closed by server'));
    }
  }

  rejectWaiters(error) {
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  readLine(label) {
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index !== -1) {
          this.waiters.splice(index, 1);
        }
        this.close();
        reject(new Error(`timed out after ${formatTimeout(this.timeoutMs)} while waiting for ${label}`));
      }, this.timeoutMs);

      this.waiters.push(waiter);
      this.pump();
    });
  }

  async readReply(label) {
    const lines = [];
    const first = await this.readLine(label);
    const match = /^(\d{3})([ -])(.*)$/.exec(first);
    if (!match) {
      throw new Error(`malformed reply: ${JSON.stringify(first)}`);
    }

    lines.push({ code: Number(match[1]), separator: match[2], text: match[3] });

    if (match[2] === '-') {
      let finished = false;
      for (let count = 1; count < MAX_REPLY_LINES; count += 1) {
        const line = await this.readLine(label);
        const continuation = /^(\d{3})([ -])(.*)$/.exec(line);
        if (!continuation) {
          throw new Error(`malformed reply: ${JSON.stringify(line)}`);
        }
        lines.push({
          code: Number(continuation[1]),
          separator: continuation[2],
          text: continuation[3],
        });
        if (continuation[2] === ' ') {
          finished = true;
          break;
        }
      }
      if (!finished) {
        throw new Error(`malformed reply: more than ${MAX_REPLY_LINES} continuation lines`);
      }
    }

    return {
      code: lines[lines.length - 1].code,
      lines,
      text: lines.map((line) => `${line.code}${line.separator}${line.text}`).join('\n'),
      extensions: parseExtensions(lines),
    };
  }

  write(line) {
    this.socket.write(`${line}\r\n`);
  }

  async sendCommand(line) {
    this.write(line);
    return this.readReply('server reply');
  }

  async command(line, expectedCodes, label) {
    let reply;
    try {
      reply = await this.sendCommand(line);
    } catch (error) {
      throw new Error(`${label} failed: ${error.message}`);
    }
    if (!expectedCodes.includes(reply.code)) {
      throw new Error(`${label} failed: ${reply.text}`);
    }
    return reply;
  }

  detach() {
    this.socket.removeListener('data', this.onData);
    this.socket.removeListener('error', this.onError);
    this.socket.removeListener('end', this.onClose);
    this.socket.removeListener('close', this.onClose);
    this.rejectWaiters(new Error('connection replaced during STARTTLS'));

    const { socket } = this;
    this.buffer = '';
    return { socket };
  }

  // Bytes the server wrote after its 220 STARTTLS reply are plaintext, not
  // TLS. A legitimate server sends nothing until the client's ClientHello, so
  // anything still buffered is either a protocol error or an injection attempt
  // and must not be replayed into the TLS session.
  assertNoBufferedPlaintext() {
    if (this.buffer.length > 0) {
      throw new Error('server sent data after the STARTTLS reply');
    }
  }

  async upgradeToTLS(host, insecure) {
    // Let any data already in flight for this event-loop turn reach the
    // buffer before deciding, then fail closed if the server sent extra
    // plaintext bytes after its STARTTLS reply.
    await new Promise((resolve) => setImmediate(resolve));
    this.assertNoBufferedPlaintext();

    const { socket } = this.detach();
    const tlsSocket = tls.connect({
      socket,
      servername: host,
      rejectUnauthorized: !insecure,
    });
    const connection = new Connection(tlsSocket, {
      timeoutMs: this.timeoutMs,
      secure: true,
    });
    await connection.waitForSecure();
    return connection;
  }

  waitForSecure() {
    return new Promise((resolve, reject) => {
      let settled = false;

      const cleanup = () => {
        clearTimeout(timer);
        this.socket.removeListener('secureConnect', onSecure);
        this.socket.removeListener('error', onError);
      };

      const finish = (error) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        if (error) {
          this.close();
          reject(error);
        } else {
          this.secure = true;
          resolve();
        }
      };

      const timer = setTimeout(() => {
        finish(new Error(`timed out after ${formatTimeout(this.timeoutMs)} during the TLS handshake`));
      }, this.timeoutMs);

      const onSecure = () => finish();
      const onError = (error) => finish(error);

      this.socket.once('secureConnect', onSecure);
      this.socket.once('error', onError);
    });
  }

  close() {
    this.closed = true;
    try {
      this.socket.destroy();
    } catch {
      // The socket may already be gone.
    }
  }
}

function parseExtensions(lines) {
  const extensions = new Set();
  const auth = new Set();

  for (const line of lines) {
    const parts = line.text.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) {
      continue;
    }

    const name = parts[0].toUpperCase();
    if (name.startsWith('AUTH=')) {
      extensions.add('AUTH');
      auth.add(name.slice('AUTH='.length));
      for (const mechanism of parts.slice(1)) {
        auth.add(mechanism.toUpperCase());
      }
      continue;
    }

    extensions.add(name);
    if (name === 'AUTH') {
      for (const mechanism of parts.slice(1)) {
        auth.add(mechanism.toUpperCase());
      }
    }
  }

  return { extensions, auth };
}

function openConnection({ host, port, tls: implicitTLS, insecure, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let socket;
    let settled = false;

    const finish = (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (socket) {
        socket.removeListener('error', onError);
      }
      if (error) {
        try {
          socket?.destroy();
        } catch {
          // Nothing to clean up.
        }
        reject(error);
        return;
      }
      resolve(socket);
    };

    const onError = (error) => finish(error);

    const timer = setTimeout(() => {
      finish(new Error(`timed out after ${formatTimeout(timeoutMs)} while connecting`));
    }, timeoutMs);

    try {
      if (implicitTLS) {
        socket = tls.connect({
          host,
          port,
          servername: host,
          rejectUnauthorized: !insecure,
        });
        socket.once('secureConnect', () => finish());
      } else {
        socket = net.connect({ host, port });
        socket.once('connect', () => finish());
      }
      socket.pause();
      socket.once('error', onError);
    } catch (error) {
      finish(error);
    }
  });
}

async function ehloOrHelo(connection) {
  let reply;
  try {
    reply = await connection.sendCommand('EHLO smtp-tester');
  } catch (error) {
    throw new Error(`EHLO/HELO failed: ${error.message}`);
  }

  if (reply.code !== 250) {
    let helo;
    try {
      helo = await connection.sendCommand('HELO smtp-tester');
    } catch (error) {
      throw new Error(`EHLO/HELO failed: ${error.message}`);
    }
    if (helo.code !== 250) {
      throw new Error(`EHLO/HELO failed: ${helo.text}`);
    }
    return { extensions: new Set(), auth: new Set() };
  }

  return reply.extensions;
}

function redactSecrets(text, secrets) {
  let redacted = text;
  for (const secret of secrets) {
    if (secret) {
      redacted = redacted.split(secret).join('[redacted]');
    }
  }
  return redacted;
}

// Base64 tokens are redacted whatever their length. A plaintext password is
// only redacted when it is long enough that replacing it cannot mangle an
// unrelated server reply; a 1-3 character password is both low-risk and
// impossible to scrub reliably from arbitrary text.
function authSecrets(password, tokens) {
  const secrets = tokens.filter(Boolean);
  if (password.length >= 4) {
    secrets.push(password);
  }
  return secrets;
}

async function authPlain(connection, username, password) {
  const token = Buffer.from(`\u0000${username}\u0000${password}`, 'utf8').toString('base64');
  const secrets = authSecrets(password, [token]);
  let reply;
  try {
    reply = await connection.sendCommand(`AUTH PLAIN ${token}`);
  } catch (error) {
    throw new Error(`AUTH failed: ${redactSecrets(error.message, secrets)}`);
  }

  // Some servers answer with a 334 challenge instead of accepting the initial
  // response; send the same token again in that case.
  if (reply.code === 334) {
    try {
      reply = await connection.sendCommand(token);
    } catch (error) {
      throw new Error(`AUTH failed: ${redactSecrets(error.message, secrets)}`);
    }
  }

  if (reply.code !== 235) {
    throw new Error(`AUTH failed: ${redactSecrets(reply.text, secrets)}`);
  }
}

async function authLogin(connection, username, password) {
  const encodedUsername = Buffer.from(username, 'utf8').toString('base64');
  const encodedPassword = Buffer.from(password, 'utf8').toString('base64');
  const secrets = authSecrets(password, [encodedUsername, encodedPassword]);

  const exchange = async (line) => {
    try {
      return await connection.sendCommand(line);
    } catch (error) {
      throw new Error(`AUTH failed: ${redactSecrets(error.message, secrets)}`);
    }
  };

  let reply = await exchange('AUTH LOGIN');
  if (reply.code !== 334) {
    throw new Error(`AUTH failed: ${redactSecrets(reply.text, secrets)}`);
  }

  reply = await exchange(encodedUsername);
  if (reply.code !== 334) {
    throw new Error(`AUTH failed: ${redactSecrets(reply.text, secrets)}`);
  }

  reply = await exchange(encodedPassword);
  if (reply.code !== 235) {
    throw new Error(`AUTH failed: ${redactSecrets(reply.text, secrets)}`);
  }
}

async function authenticate(connection, config, capabilities) {
  if (capabilities.auth.has('LOGIN') && !capabilities.auth.has('PLAIN')) {
    return authLogin(connection, config.user, config.password);
  }
  return authPlain(connection, config.user, config.password);
}

function rfc1123z(date) {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad = (value) => String(Math.abs(value)).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const absolute = Math.abs(offset);

  return `${days[date.getDay()]}, ${pad(date.getDate())} ${months[date.getMonth()]} `
    + `${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} `
    + `${sign}${pad(Math.floor(absolute / 60))}${pad(absolute % 60)}`;
}

function buildTestMessage(sender, receiver, now = new Date()) {
  return `From: ${sender}\r\n`
    + `To: ${receiver}\r\n`
    + 'Subject: smtp-tester test email\r\n'
    + `Date: ${rfc1123z(now)}\r\n`
    + `Message-ID: <${now.getTime()}000000@smtp-tester>\r\n`
    + '\r\n'
    + 'This is a test email sent by smtp-tester to verify SMTP connectivity.\r\n';
}

function dotStuff(message) {
  return message
    .split('\r\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n');
}

async function run(config, options = {}) {
  const write = options.write || ((text) => process.stdout.write(text));
  const logStep = (text) => {
    if (config.verbose) {
      write(`${text}\n`);
    }
  };

  const address = formatAddress(config.host, config.port);
  write(`Connecting to ${address} ...\n`);

  let socket;
  try {
    socket = await openConnection(config);
  } catch (error) {
    throw new Error(`connecting to ${address}: ${error.message}`);
  }

  let connection = new Connection(socket, {
    timeoutMs: config.timeoutMs,
    secure: config.tls,
  });

  try {
    logStep('\u2192 TCP connection established');

    let greeting;
    try {
      greeting = await connection.readReply('greeting');
    } catch (error) {
      throw new Error(`greeting failed: ${error.message}`);
    }
    if (greeting.code !== 220) {
      throw new Error(`greeting failed: ${greeting.text}`);
    }

    logStep('\u2192 SMTP session opened, sending EHLO');
    let capabilities = await ehloOrHelo(connection);

    if (config.starttls && !config.tls) {
      if (capabilities.extensions.has('STARTTLS')) {
        logStep('\u2192 Server supports STARTTLS, upgrading connection');
        await connection.command('STARTTLS', [220], 'STARTTLS');
        try {
          connection = await connection.upgradeToTLS(config.host, config.insecure);
        } catch (error) {
          throw new Error(`STARTTLS failed: ${error.message}`);
        }
        logStep('\u2192 TLS handshake complete');
        capabilities = await ehloOrHelo(connection);
      } else {
        throw new Error(
          'STARTTLS failed: server does not advertise STARTTLS; refusing to continue in plaintext '
          + '(use --no-starttls or --starttls=false to allow an unencrypted session)',
        );
      }
    }

    if (config.user) {
      logStep(`\u2192 Authenticating as ${config.user}`);
      if (!connection.secure && !config.insecure) {
        throw new Error(
          'AUTH failed: refusing to send credentials over an unencrypted connection '
          + '(use --tls, STARTTLS or --insecure)',
        );
      }
      await authenticate(connection, config, capabilities);
      logStep('\u2192 Authentication succeeded');
    }

    logStep(`\u2192 Sending MAIL FROM:<${config.sender}>`);
    await connection.command(`MAIL FROM:<${config.sender}>`, [250], 'MAIL FROM');

    logStep(`\u2192 Sending RCPT TO:<${config.receiver}>`);
    await connection.command(`RCPT TO:<${config.receiver}>`, [250, 251], 'RCPT TO');

    if (config.send) {
      logStep('\u2192 Sending DATA (test email body)');
      await connection.command('DATA', [354], 'DATA');

      const message = buildTestMessage(config.sender, config.receiver);
      connection.socket.write(`${dotStuff(message)}.\r\n`);

      let accepted;
      try {
        accepted = await connection.readReply('message body');
      } catch (error) {
        throw new Error(`server rejected message body: ${error.message}`);
      }
      if (accepted.code !== 250) {
        throw new Error(`server rejected message body: ${accepted.text}`);
      }
      logStep('\u2192 Test email accepted by server');
    } else {
      logStep('\u2192 Resetting session (no message body sent)');
      await connection.command('RSET', [250], 'RSET');
    }

    logStep('\u2192 Sending QUIT');
    await connection.command('QUIT', [221], 'QUIT');
  } finally {
    connection.close();
  }
}

module.exports = {
  Connection,
  buildTestMessage,
  dotStuff,
  formatAddress,
  parseExtensions,
  rfc1123z,
  run,
};
