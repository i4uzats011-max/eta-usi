require('./win-readlink-fix.js');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const cwd = process.cwd();
const nextDir = path.join(cwd, '.next');
const buildIdPath = path.join(nextDir, 'BUILD_ID');
const mmPath = path.join(nextDir, 'server', 'middleware-manifest.json');

// If .next holds an incomplete production build or missing manifest, wipe .next cleanly before starting dev
if (fs.existsSync(buildIdPath) && !fs.existsSync(mmPath)) {
  try {
    fs.rmSync(nextDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

const env = { ...process.env };
if (process.platform === 'win32') {
  const absFix = path.resolve(__dirname, 'win-readlink-fix.js');
  const reqTarget = absFix.includes(' ') ? './scripts/win-readlink-fix.js' : absFix;
  const prev = env.NODE_OPTIONS ? `${env.NODE_OPTIONS} ` : '';
  if (!prev.includes('win-readlink-fix.js')) {
    env.NODE_OPTIONS = `${prev}--require ${reqTarget}`;
  }
}

// Watchdog: during dev compilation on Windows external drives, if .next/server exists without
// middleware-manifest.json, seed an empty valid manifest so DevServer never throws MODULE_NOT_FOUND.
const watchdog = setInterval(() => {
  try {
    const serverDir = path.join(nextDir, 'server');
    if (fs.existsSync(serverDir) && !fs.existsSync(mmPath)) {
      fs.writeFileSync(
        mmPath,
        JSON.stringify({ version: 2, sortedMiddleware: [], middleware: {}, functions: {} })
      );
    }
  } catch {
    // ignore transient FS locks
  }
}, 400);
if (watchdog.unref) watchdog.unref();

const nextBin = path.join(cwd, 'node_modules', 'next', 'dist', 'bin', 'next');
const extraArgs = process.argv.slice(2);
const child = spawn(process.execPath, [nextBin, 'dev', ...extraArgs], {
  stdio: 'inherit',
  env,
});

child.on('exit', (code) => {
  clearInterval(watchdog);
  process.exit(code === null ? 0 : code);
});
