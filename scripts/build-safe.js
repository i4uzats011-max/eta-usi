require('./win-readlink-fix.js');
const { spawnSync } = require('child_process');
const path = require('path');

const env = { ...process.env };
if (process.platform === 'win32') {
  const absFix = path.resolve(__dirname, 'win-readlink-fix.js');
  const reqTarget = absFix.includes(' ') ? './scripts/win-readlink-fix.js' : absFix;
  const prev = env.NODE_OPTIONS ? `${env.NODE_OPTIONS} ` : '';
  if (!prev.includes('win-readlink-fix.js')) {
    env.NODE_OPTIONS = `${prev}--require ${reqTarget}`;
  }
}

const nextBin = path.join(process.cwd(), 'node_modules', 'next', 'dist', 'bin', 'next');
const res = spawnSync(process.execPath, [nextBin, 'build'], {
  stdio: 'inherit',
  env,
});

process.exit(res.status === null ? 1 : res.status);
