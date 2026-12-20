import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { encodeRespCommand, parseRespFrame, localRedisCommand, closeLocalRedisConnection } from '../lib/localRedisTcp';
import { bumpAppCacheVersion, cachedAppFetch, getAppCacheVersion } from '../lib/redis';

test('RESP2 encoder and frame parser handle multi-byte Hindi/Chinese UTF-8, fragments, integers, and nulls', () => {
  const utf8Sample = 'रसीद #261215042 • 优斯国际贸易 • Dresses & Gowns';
  const encoded = encodeRespCommand(['SET', 'k:utf8', utf8Sample, 'EX', 60]);
  const parsed = parseRespFrame(encoded);
  assert.ok(parsed);
  assert.equal(parsed.bytesRead, encoded.length);
  assert.deepEqual(parsed.value, ['SET', 'k:utf8', utf8Sample, 'EX', '60']);

  // Fragmented bulk string returns null until final CRLF arrives
  const bulk = Buffer.from(`$${Buffer.byteLength(utf8Sample, 'utf8')}\r\n${utf8Sample}\r\n`, 'utf8');
  assert.equal(parseRespFrame(bulk.subarray(0, 12)), null);
  const fullBulk = parseRespFrame(bulk);
  assert.equal(fullBulk?.value, utf8Sample);

  // Null bulk and integer frames
  assert.equal(parseRespFrame(Buffer.from('$-1\r\n'))?.value, null);
  assert.equal(parseRespFrame(Buffer.from(':42\r\n'))?.value, 42);
  assert.throws(() => parseRespFrame(Buffer.from('-ERR invalid\r\n')), /invalid/);
});

test('localRedisCommand + cachedAppFetch share versioned Redis cache and invalidate cleanly via INCR', async () => {
  const store = new Map<string, string>();
  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length > 0) {
        const parsed = parseRespFrame(buf);
        if (!parsed) break;
        buf = buf.subarray(parsed.bytesRead);
        const args = (parsed.value as string[]) || [];
        const cmd = String(args[0] || '').toUpperCase();
        if (cmd === 'PING') {
          sock.write('+PONG\r\n');
        } else if (cmd === 'GET') {
          const val = store.get(String(args[1]));
          if (val === undefined) sock.write('$-1\r\n');
          else sock.write(Buffer.concat([Buffer.from(`$${Buffer.byteLength(val, 'utf8')}\r\n`), Buffer.from(val, 'utf8'), Buffer.from('\r\n')]));
        } else if (cmd === 'SET') {
          store.set(String(args[1]), String(args[2]));
          sock.write('+OK\r\n');
        } else if (cmd === 'INCR') {
          const next = (parseInt(store.get(String(args[1])) || '0', 10) || 0) + 1;
          store.set(String(args[1]), String(next));
          sock.write(`:${next}\r\n`);
        } else if (cmd === 'DEL') {
          const existed = store.delete(String(args[1])) ? 1 : 0;
          sock.write(`:${existed}\r\n`);
        } else {
          sock.write('+OK\r\n');
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as net.AddressInfo;
  const prevUrl = process.env.REDIS_URL;
  process.env.REDIS_URL = `redis://127.0.0.1:${addr.port}`;

  try {
    assert.equal(await localRedisCommand(['PING']), 'PONG');

    let computeCount = 0;
    const r1 = await cachedAppFetch('warehouse', 'list_p1', 60, async () => {
      computeCount++;
      return { receipts: ['261215042', '优斯国际贸易'], computeCount };
    });
    const r2 = await cachedAppFetch('warehouse', 'list_p1', 60, async () => {
      computeCount++;
      return { receipts: ['should_not_run'], computeCount };
    });
    assert.equal(computeCount, 1);
    assert.deepEqual(r1, r2);

    // Mutate -> INCR namespace invalidates all workers immediately without KEYS/SCAN
    await bumpAppCacheVersion('warehouse');
    assert.equal(await getAppCacheVersion('warehouse'), 1);

    const r3 = await cachedAppFetch('warehouse', 'list_p1', 60, async () => {
      computeCount++;
      return { receipts: ['261219004'], computeCount };
    });
    assert.equal(computeCount, 2);
    assert.deepEqual(r3.receipts, ['261219004']);
  } finally {
    closeLocalRedisConnection();
    if (prevUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = prevUrl;
    (server as net.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
