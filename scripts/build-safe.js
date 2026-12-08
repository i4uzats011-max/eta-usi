require('./win-readlink-fix.js');
const { spawnSync } = require('child_process');
const fs = require('fs');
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

const exitCode = res.status === null ? 1 : res.status;
if (exitCode === 0) {
  // Ensure middleware-manifest.json always exists for next start on Windows drives
  try {
    const serverDir = path.join(process.cwd(), '.next', 'server');
    const mmPath = path.join(serverDir, 'middleware-manifest.json');
    if (fs.existsSync(serverDir) && !fs.existsSync(mmPath)) {
      fs.writeFileSync(
        mmPath,
        JSON.stringify({ version: 2, sortedMiddleware: [], middleware: {}, functions: {} }, null, 2)
      );
    }
  } catch {
    // non-fatal
  }
}

process.exit(exitCode);
