#!/usr/bin/env node
'use strict';

const { spawnSync } = require('node:child_process');
const { constants } = require('node:os');
const path = require('node:path');

const platforms = { linux: 'linux', darwin: 'darwin', win32: 'windows' };
const architectures = { x64: 'amd64', arm64: 'arm64' };

function main() {
  const platform = platforms[process.platform];
  const architecture = architectures[process.arch];

  if (!platform || !architecture) {
    console.error(`smtp-tester: unsupported platform ${process.platform}/${process.arch}`);
    return 1;
  }

  const extension = platform === 'windows' ? '.exe' : '';
  const filename = `smtp-tester-${platform}-${architecture}${extension}`;
  const executable = path.join(__dirname, '..', 'dist', 'npm', filename);
  const result = spawnSync(executable, process.argv.slice(2), { stdio: 'inherit' });

  if (result.error?.code === 'ENOENT') {
    console.error(`smtp-tester: package is missing its bundled executable (${filename})`);
    return 1;
  }

  if (result.error?.code === 'EACCES') {
    console.error(`smtp-tester: permission denied running bundled executable (${filename})`);
    return 1;
  }

  if (result.error) {
    console.error(`smtp-tester: could not launch bundled executable (${result.error.code})`);
    return 1;
  }

  if (result.signal) {
    return 128 + (constants.signals[result.signal] || 0);
  }

  return result.status ?? 1;
}

process.exitCode = main();
