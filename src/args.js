'use strict';

const { version: VERSION } = require('../package.json');

const DEFAULTS = Object.freeze({
  host: '',
  port: 587,
  sender: '',
  receiver: '',
  user: '',
  password: '',
  timeoutMs: 10_000,
  tls: false,
  starttls: true,
  insecure: false,
  verbose: false,
  send: false,
  version: false,
  help: false,
});

const STRING_FLAGS = new Map([
  ['host', 'host'],
  ['smtphost', 'host'],
  ['sender', 'sender'],
  ['receiver', 'receiver'],
  ['recipient', 'receiver'],
  ['user', 'user'],
  ['password', 'password'],
]);

const VALUE_FLAGS = new Map([
  ...STRING_FLAGS,
  ['port', 'port'],
  ['timeout', 'timeout'],
]);

const BOOLEAN_FLAGS = new Map([
  ['tls', 'tls'],
  ['starttls', 'starttls'],
  ['insecure', 'insecure'],
  ['verbose', 'verbose'],
  ['send', 'send'],
  ['version', 'version'],
]);

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

function parseArgs(argv) {
  const config = { ...DEFAULTS };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];

    if (token === '--') {
      if (index + 1 < argv.length) {
        throw new UsageError(`unexpected argument: ${argv[index + 1]}`);
      }
      break;
    }

    if (!token.startsWith('-') || token === '-') {
      throw new UsageError(`unexpected argument: ${token}`);
    }

    const body = token.startsWith('--') ? token.slice(2) : token.slice(1);
    if (body === '') {
      throw new UsageError(`unexpected argument: ${token}`);
    }

    const equals = body.indexOf('=');
    const name = equals === -1 ? body : body.slice(0, equals);
    const inlineValue = equals === -1 ? undefined : body.slice(equals + 1);

    if (name === 'h' || name === 'help') {
      if (inlineValue !== undefined) {
        throw new UsageError('flag --help does not take a value');
      }
      config.help = true;
      continue;
    }

    if (name.startsWith('no-')) {
      const negated = name.slice(3);
      const target = BOOLEAN_FLAGS.get(negated);
      if (!target) {
        throw new UsageError(`flag provided but not defined: -${name}`);
      }
      if (inlineValue !== undefined) {
        throw new UsageError(`flag --no-${negated} does not take a value`);
      }
      config[target] = false;
      continue;
    }

    const booleanTarget = BOOLEAN_FLAGS.get(name);
    if (booleanTarget) {
      if (inlineValue !== undefined) {
        config[booleanTarget] = parseBoolean(inlineValue, name);
      } else if (index + 1 < argv.length && /^(true|false)$/i.test(argv[index + 1])) {
        config[booleanTarget] = parseBoolean(argv[index + 1], name);
        index += 1;
      } else {
        config[booleanTarget] = true;
      }
      continue;
    }

    const target = VALUE_FLAGS.get(name);
    if (!target) {
      throw new UsageError(`flag provided but not defined: -${name}`);
    }

    let value = inlineValue;
    if (value === undefined) {
      if (index + 1 >= argv.length) {
        throw new UsageError(`flag needs an argument: -${name}`);
      }
      index += 1;
      value = argv[index];
    }

    if (target === 'port') {
      config.port = parsePort(value, name);
    } else if (target === 'timeout') {
      config.timeoutMs = parseDuration(value, 'timeout');
    } else {
      config[target] = value;
    }
  }

  validateHost(config.host);
  validateAddress('sender', config.sender);
  validateAddress('receiver', config.receiver);

  return config;
}

function parseBoolean(value, name) {
  if (/^(true|1|t)$/i.test(value)) {
    return true;
  }
  if (/^(false|0|f)$/i.test(value)) {
    return false;
  }
  throw new UsageError(`invalid boolean value "${value}" for --${name}`);
}

function parsePort(value, name) {
  if (!/^\d+$/.test(value)) {
    throw new UsageError(`invalid value "${value}" for --${name}: expected a port number`);
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new UsageError(`invalid value "${value}" for --${name}: expected a port between 1 and 65535`);
  }
  return port;
}

// Matches Go's time.ParseDuration closely enough for the CLI: unit suffixes
// (ns, us, ms, s, m, h), compound values such as 1m30s, and a bare number
// that means seconds.
function parseDuration(value, name = 'timeout') {
  const input = String(value).trim();
  if (input === '') {
    throw new UsageError(`invalid value "${value}" for --${name}: expected a duration such as 10s, 500ms or 1m`);
  }

  if (/^[+-]?\d+(?:\.\d+)?$/.test(input)) {
    return finishDuration(Number(input) * 1000, value, name);
  }

  let sign = 1;
  let body = input;
  if (body[0] === '+' || body[0] === '-') {
    sign = body[0] === '-' ? -1 : 1;
    body = body.slice(1);
  }

  const units = {
    ns: 1e-6,
    us: 1e-3,
    '\u00b5s': 1e-3,
    '\u03bcs': 1e-3,
    ms: 1,
    s: 1000,
    m: 60_000,
    h: 3_600_000,
  };

  const pattern = /(\d+(?:\.\d+)?)(ns|us|\u00b5s|\u03bcs|ms|s|m|h)/y;
  let total = 0;
  let offset = 0;

  while (offset < body.length) {
    pattern.lastIndex = offset;
    const match = pattern.exec(body);
    if (!match || match.index !== offset) {
      throw new UsageError(`invalid value "${value}" for --${name}: expected a duration such as 10s, 500ms or 1m`);
    }
    total += Number(match[1]) * units[match[2]];
    offset = pattern.lastIndex;
  }

  return finishDuration(sign * total, value, name);
}

function finishDuration(milliseconds, value, name) {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) {
    throw new UsageError(`invalid value "${value}" for --${name}: duration must be greater than zero`);
  }
  return milliseconds;
}

function validateHost(host) {
  if (host && /[\r\n]/.test(host)) {
    throw new UsageError('invalid --host value: must not contain CR or LF');
  }
}

// Addresses are written into MAIL FROM and RCPT TO commands, so reject the
// characters that could end the command or inject a second one.
function validateAddress(flag, value) {
  if (!value) {
    return;
  }
  if (/[\r\n<>]/.test(value)) {
    throw new UsageError(`invalid --${flag} address: must not contain CR, LF, "<" or ">"`);
  }
}

function resolvePassword(flagValue, environmentValue) {
  if (flagValue !== '') {
    return flagValue;
  }
  return environmentValue || '';
}

function shouldPromptForPassword({ isTTY, username, password }) {
  return Boolean(isTTY && username && !password);
}

function missingRequiredFlags(config) {
  const missing = [];
  if (!config.host) {
    missing.push('-smtphost');
  }
  if (!config.sender) {
    missing.push('-sender');
  }
  if (!config.receiver) {
    missing.push('-receiver');
  }
  return missing;
}

function printUsage(stream) {
  stream.write(`smtp-tester ${VERSION}\n\n`);
  stream.write('Usage:\n');
  stream.write('  smtp-tester --smtphost=smtp.example.com --port=587 --sender=a@x.com --receiver=b@y.com\n\n');
  stream.write('The password may also be supplied in the SMTP_PASSWORD environment\n');
  stream.write('variable; it is used when --password is empty.\n\n');
  stream.write('Flags:\n');
  stream.write('  --host, --smtphost string\n');
  stream.write('        SMTP server host (required)\n');
  stream.write('  --port int\n');
  stream.write('        SMTP server port (default 587)\n');
  stream.write('  --sender string\n');
  stream.write('        Sender (MAIL FROM) address (required)\n');
  stream.write('  --receiver, --recipient string\n');
  stream.write('        Receiver (RCPT TO) address (required)\n');
  stream.write('  --user string\n');
  stream.write('        Username for AUTH (optional)\n');
  stream.write('  --password string\n');
  stream.write('        Password for AUTH (optional; falls back to SMTP_PASSWORD)\n');
  stream.write('  --timeout duration\n');
  stream.write('        Connection/command timeout (default 10s; accepts 500ms, 1m, or a number of seconds)\n');
  stream.write('  --tls\n');
  stream.write('        Connect using implicit TLS (e.g. port 465)\n');
  stream.write('  --starttls\n');
  stream.write('        Require STARTTLS and fail if the server does not advertise it (default true; use --no-starttls to allow plaintext)\n');
  stream.write('  --insecure\n');
  stream.write('        Skip TLS certificate verification\n');
  stream.write('  --verbose\n');
  stream.write('        Print each SMTP step\n');
  stream.write('  --send\n');
  stream.write('        Actually send a test email to --receiver instead of just checking the handshake (RSET)\n');
  stream.write('  --version\n');
  stream.write('        Print version and exit\n');
  stream.write('  --help, -h\n');
  stream.write('        Print this help and exit\n');
}

module.exports = {
  DEFAULTS,
  VERSION,
  UsageError,
  parseArgs,
  parseBoolean,
  parseDuration,
  parsePort,
  validateAddress,
  validateHost,
  resolvePassword,
  shouldPromptForPassword,
  missingRequiredFlags,
  printUsage,
};
