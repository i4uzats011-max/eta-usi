import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export function resolvePythonBinary(): string {
  const candidates = [
    process.env.CUSTOMS_ML_PYTHON,
    'C:\\Users\\USER\\AppData\\Local\\Programs\\Python\\Python314\\python.exe',
    'python',
    'py',
  ].filter(Boolean) as string[];

  for (const cand of candidates) {
    if (cand.includes('\\') || cand.includes('/')) {
      if (fs.existsSync(cand)) return cand;
    } else {
      return cand;
    }
  }
  return 'python';
}

export async function runCustomsMlCli(args: string[], timeoutMs = 180_000): Promise<any> {
  const pyBin = resolvePythonBinary();
  const cwd = process.cwd();
  const { stdout, stderr } = await execFileAsync(pyBin, ['-m', 'ml_customs.cli', ...args], {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 20 * 1024 * 1024,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  const text = String(stdout || '').trim();
  if (!text) {
    throw new Error(stderr || 'Empty output from ml_customs.cli');
  }
  return JSON.parse(text);
}

export function getLocalCustomsDataPaths() {
  const base = path.join(process.cwd(), 'ml_customs', 'data');
  return {
    base,
    summaryPath: path.join(base, 'trained_summary.json'),
    vectorMetaPath: path.join(base, 'vector_meta.json'),
    uploadsDir: path.join(base, 'zip_uploads'),
  };
}
