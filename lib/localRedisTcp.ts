import net from 'net';

export type RespValue = string | number | null | RespValue[];

export interface RespParseResult {
  value: RespValue;
  bytesRead: number;
}

const CRLF = Buffer.from('\r\n');

/**
 * Encodes a Redis RESP2 command array using exact UTF-8 byte lengths so multi-byte
 * Hindi/Chinese strings and large JSON payloads never truncate or misalign frames.
 */
export function encodeRespCommand(args: Array<string | number>): Buffer {
  const chunks: Buffer[] = [Buffer.from(`*${args.length}\r\n`, 'utf8')];
  for (const arg of args) {
    const valBuf = Buffer.from(String(arg), 'utf8');
    chunks.push(Buffer.from(`$${valBuf.length}\r\n`, 'utf8'), valBuf, CRLF);
  }
  return Buffer.concat(chunks);
}

/**
 * Parses one complete RESP2 frame from a byte Buffer.
 * Returns `null` if more TCP bytes are needed to complete the frame.
 */
export function parseRespFrame(buf: Buffer, offset = 0): RespParseResult | null {
  if (offset >= buf.length) return null;
  const lineEnd = buf.indexOf(CRLF, offset);
  if (lineEnd === -1) return null;

  const prefix = String.fromCharCode(buf[offset]);
  const lineStr = buf.toString('utf8', offset + 1, lineEnd);

  if (prefix === '+') {
    return { value: lineStr, bytesRead: lineEnd + 2 - offset };
  }
  if (prefix === ':') {
    return { value: Number(lineStr), bytesRead: lineEnd + 2 - offset };
  }
  if (prefix === '-') {
    throw new Error(lineStr || 'Redis command error');
  }
  if (prefix === '$') {
    const byteLen = parseInt(lineStr, 10);
    if (byteLen < 0) {
      return { value: null, bytesRead: lineEnd + 2 - offset };
    }
    const payloadStart = lineEnd + 2;
    const frameEnd = payloadStart + byteLen + 2;
    if (buf.length < frameEnd) return null;
    return {
      value: buf.toString('utf8', payloadStart, payloadStart + byteLen),
      bytesRead: frameEnd - offset,
    };
  }
  if (prefix === '*') {
    const count = parseInt(lineStr, 10);
    if (count < 0) {
      return { value: null, bytesRead: lineEnd + 2 - offset };
    }
    const items: RespValue[] = [];
    let cursor = lineEnd + 2;
    for (let i = 0; i < count; i++) {
      const child = parseRespFrame(buf, cursor);
      if (!child) return null;
      items.push(child.value);
      cursor += child.bytesRead;
    }
    return { value: items, bytesRead: cursor - offset };
  }

  throw new Error(`Unsupported RESP2 prefix byte: ${prefix}`);
}

interface ParsedRedisEndpoint {
  host: string;
  port: number;
  password: string;
}

function resolveLocalRedisEndpoint(): ParsedRedisEndpoint | null {
  const raw = (process.env.REDIS_URL || process.env.LOCAL_REDIS_URL || '').trim();
  if (raw) {
    try {
      const u = new URL(raw);
      return {
        host: u.hostname || '127.0.0.1',
        port: parseInt(u.port || '6379', 10) || 6379,
        password: decodeURIComponent(u.password || ''),
      };
    } catch {
      return null;
    }
  }
  if (process.env.LOCAL_REDIS_HOST) {
    return {
      host: process.env.LOCAL_REDIS_HOST.trim(),
      port: parseInt(process.env.LOCAL_REDIS_PORT || '6379', 10) || 6379,
      password: process.env.LOCAL_REDIS_PASSWORD || '',
    };
  }
  return null;
}

export function isLocalRedisConfigured(): boolean {
  return Boolean(resolveLocalRedisEndpoint());
}

interface PendingOp {
  resolve: (v: RespValue) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let socket: net.Socket | null = null;
let socketReady = false;
let connectingPromise: Promise<net.Socket> | null = null;
let rxBuffer: Buffer = Buffer.alloc(0);
const replyQueue: PendingOp[] = [];
let disabledUntilMs = 0;

function resetSocket(err?: Error) {
  socketReady = false;
  connectingPromise = null;
  if (socket) {
    socket.removeAllListeners();
    socket.destroy();
    socket = null;
  }
  rxBuffer = Buffer.alloc(0);
  while (replyQueue.length > 0) {
    const op = replyQueue.shift()!;
    clearTimeout(op.timer);
    op.reject(err || new Error('Local Redis connection closed'));
  }
}

function drainRxBuffer() {
  while (replyQueue.length > 0) {
    let parsed: RespParseResult | null = null;
    try {
      parsed = parseRespFrame(rxBuffer, 0);
    } catch (err: any) {
      const op = replyQueue.shift()!;
      clearTimeout(op.timer);
      rxBuffer = Buffer.alloc(0);
      op.reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    if (!parsed) return;
    rxBuffer = rxBuffer.subarray(parsed.bytesRead);
    const op = replyQueue.shift()!;
    clearTimeout(op.timer);
    op.resolve(parsed.value);
  }
}

async function ensureConnected(): Promise<net.Socket | null> {
  const cfg = resolveLocalRedisEndpoint();
  if (!cfg) return null;
  if (Date.now() < disabledUntilMs) return null;
  if (socket && socketReady && !socket.destroyed) return socket;
  if (connectingPromise) return connectingPromise;

  connectingPromise = new Promise<net.Socket>((resolve, reject) => {
    const s = net.createConnection({ host: cfg.host, port: cfg.port });
    s.setNoDelay(true);
    let settled = false;

    const failTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        disabledUntilMs = Date.now() + 15_000;
        resetSocket(new Error('Local Redis TCP connect timeout'));
        reject(new Error('Local Redis TCP connect timeout'));
      }
    }, 1000);

    s.on('data', (chunk: Buffer) => {
      rxBuffer = rxBuffer.length === 0 ? chunk : Buffer.concat([rxBuffer, chunk]);
      drainRxBuffer();
    });

    s.on('error', (err) => {
      clearTimeout(failTimer);
      disabledUntilMs = Date.now() + 15_000;
      if (!settled) {
        settled = true;
        reject(err);
      }
      resetSocket(err);
    });

    s.on('close', () => {
      clearTimeout(failTimer);
      if (!settled) {
        settled = true;
        reject(new Error('Local Redis socket closed during connect'));
      }
      resetSocket();
    });

    s.once('connect', () => {
      clearTimeout(failTimer);
      socket = s;
      if (cfg.password) {
        const authTimer = setTimeout(() => {
          disabledUntilMs = Date.now() + 15_000;
          resetSocket(new Error('Local Redis AUTH timeout'));
        }, 1000);
        replyQueue.push({
          resolve: () => {
            clearTimeout(authTimer);
            socketReady = true;
            connectingPromise = null;
            settled = true;
            resolve(s);
          },
          reject: (e) => {
            clearTimeout(authTimer);
            disabledUntilMs = Date.now() + 15_000;
            settled = true;
            reject(e);
          },
          timer: authTimer,
        });
        s.write(encodeRespCommand(['AUTH', cfg.password]));
      } else {
        socketReady = true;
        connectingPromise = null;
        settled = true;
        resolve(s);
      }
    });
  });

  try {
    return await connectingPromise;
  } catch {
    return null;
  }
}

/**
 * Executes a single Redis command over local TCP loopback (<1ms on VPS).
 * Gracefully returns `null` when local Redis is not configured or unreachable.
 */
export async function localRedisCommand(
  args: Array<string | number>,
  timeoutMs = 3000
): Promise<RespValue | null> {
  const s = await ensureConnected();
  if (!s || !socketReady || s.destroyed) return null;

  return await new Promise<RespValue | null>((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve(null);
      }
    }, timeoutMs);

    replyQueue.push({
      resolve: (val) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(val);
        }
      },
      reject: () => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(null);
        }
      },
      timer,
    });

    try {
      s.write(encodeRespCommand(args));
    } catch (writeErr: any) {
      resetSocket(writeErr instanceof Error ? writeErr : new Error('Redis write failed'));
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(null);
      }
    }
  });
}

export function closeLocalRedisConnection() {
  disabledUntilMs = 0;
  resetSocket();
}
