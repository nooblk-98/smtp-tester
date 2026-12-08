#!/usr/bin/env node

'use strict';

const {
  parseArgs,
  printUsage,
  resolvePassword,
  shouldPromptForPassword,
  missingRequiredFlags,
  VERSION,
} = require('../src/args');
const { promptPassword } = require('../src/prompt');
const { run } = require('../src/smtp');

async function main(argv = process.argv.slice(2), io = {}) {
  const stdin = io.stdin || process.stdin;
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const environment = io.env || process.env;

  let config;
  try {
    config = parseArgs(argv);
  } catch (error) {
    stderr.write(`${error.message}\n\n`);
    printUsage(stderr);
    return 2;
  }

  if (config.help) {
    printUsage(stdout);
    return 0;
  }

  if (config.version) {
    stdout.write(`smtp-tester ${VERSION}\n`);
    return 0;
  }

  const missing = missingRequiredFlags(config);
  if (missing.length > 0) {
    stderr.write(`Missing required flag(s): ${missing.join(', ')}\n\n`);
    printUsage(stderr);
    return 2;
  }

  config.password = resolvePassword(config.password, environment.SMTP_PASSWORD);

  if (shouldPromptForPassword({
    isTTY: Boolean(stdin.isTTY),
    username: config.user,
    password: config.password,
  })) {
    try {
      config.password = await promptPassword({ input: stdin, output: stderr });
    } catch (error) {
      stderr.write(`\n\u274c FAILED: ${error.message}\n`);
      return 1;
    }
  }

  try {
    await run(config, { write: (text) => stdout.write(text) });
  } catch (error) {
    stderr.write(`\n\u274c FAILED: ${error.message}\n`);
    return 1;
  }

  if (config.send) {
    stdout.write(`\n\u2705 SUCCESS: test email sent to ${config.receiver}.\n`);
  } else {
    stdout.write('\n\u2705 SUCCESS: SMTP server accepted the full handshake.\n');
  }

  return 0;
}

if (require.main === module) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      process.stderr.write(`\n\u274c FAILED: ${error.message}\n`);
      process.exitCode = 1;
    });
}

module.exports = { main };
