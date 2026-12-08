require('./win-readlink-fix.js');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const cwd = process.cwd();
const nextDir = path.join(cwd, '.next');
const buildIdPath = path.join(nextDir, 'BUILD_ID');
const serverDir = path.join(nextDir, 'server');
const mmPath = path.join(serverDir, 'middleware-manifest.json');

const env = { ...process.env };
if (process.platform === 'win32') {
  const absFix = path.resolve(__dirname, 'win-readlink-fix.js');
  const reqTarget = absFix.includes(' ') ? './scripts/win-readlink-fix.js' : absFix;
  const prev = env.NODE_OPTIONS ? `${env.NODE_OPTIONS} ` : '';
  if (!prev.includes('win-readlink-fix.js')) {
    env.NODE_OPTIONS = `${prev}--require ${reqTarget}`;
  }
}

const extraArgs = process.argv.slice(2);

// If production build is missing or incomplete, fall back safely or repair manifest
if (!fs.existsSync(buildIdPath)) {
  console.warn('[start-safe] No .next/BUILD_ID found - running dev-safe fallback so server boots without error.');
  const devRes = spawnSync(process.execPath, [path.join(__dirname, 'dev-safe.js'), ...extraArgs], {
    stdio: 'inherit',
    env,
  });
  process.exit(devRes.status === null ? 0 : devRes.status);
}

if (fs.existsSync(serverDir) && !fs.existsSync(mmPath)) {
  try {
    fs.writeFileSync(
      mmPath,
      JSON.stringify({ version: 2, sortedMiddleware: [], middleware: {}, functions: {} }, null, 2)
    );
  } catch {
    // ignore
  }
}

const nextBin = path.join(cwd, 'node_modules', 'next', 'dist', 'bin', 'next');
const child = spawn(process.execPath, [nextBin, 'start', ...extraArgs], {
  stdio: 'inherit',
  env,
});

child.on('exit', (code) => {
  process.exit(code === null ? 0 : code);
});
