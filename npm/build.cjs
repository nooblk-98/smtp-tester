'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { version } = require('../package.json');

const root = path.join(__dirname, '..');
const output = path.join(root, 'dist', 'npm');

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });

for (const platform of ['linux', 'darwin', 'windows']) {
  for (const architecture of ['amd64', 'arm64']) {
    const extension = platform === 'windows' ? '.exe' : '';
    const executable = path.join(output, `smtp-tester-${platform}-${architecture}${extension}`);

    execFileSync('go', [
      'build', '-trimpath', '-ldflags', `-s -w -X main.version=${version}`, '-o', executable, '.',
    ], {
      cwd: root,
      env: { ...process.env, GOOS: platform, GOARCH: architecture, CGO_ENABLED: '0' },
      stdio: 'inherit',
    });
    fs.chmodSync(executable, 0o755);
  }
}
