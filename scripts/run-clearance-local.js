const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const pythonPath = process.platform === 'win32'
  ? path.join(root, '.venv', 'Scripts', 'python.exe')
  : path.join(root, '.venv', 'bin', 'python');

if (!fs.existsSync(pythonPath)) {
  console.error(`Project virtualenv Python was not found: ${pythonPath}`);
  console.error('Create it with: py -m venv .venv');
  process.exit(2);
}

const result = spawnSync(pythonPath, ['-m', 'ml_customs.clearance_workbook', ...process.argv.slice(2)], {
  cwd: root,
  stdio: 'inherit',
  env: process.env,
});

if (result.error) {
  console.error(`Unable to start local clearance processor: ${result.error.message}`);
  process.exit(2);
}
process.exit(result.status === null ? 1 : result.status);
