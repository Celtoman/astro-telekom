const test = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { connect } = require('node:net');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const apiRequire = createRequire(resolve(__dirname, '../apps/api/package.json'));
const { createRateLimitOptions, rateLimitForPath, rateLimitKeyForRequest } = apiRequire('./dist/security-options');

function post(port, target) {
  return new Promise((resolveResponse, reject) => {
    const socket = connect(port, '127.0.0.1');
    let response = '';
    socket.setTimeout(5000, () => socket.destroy(new Error('HTTP probe timed out')));
    socket.on('connect', () => socket.end(`POST ${target} HTTP/1.1\r\nHost: localhost:${port}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`));
    socket.on('data', chunk => { response += chunk; });
    socket.on('error', reject);
    socket.on('end', () => resolveResponse(response));
  });
}

test('origin and absolute POST targets share strict limits and counters, independently of other buckets', async () => {
  const { FastifyAdapter } = apiRequire('@nestjs/platform-fastify');
  const app = new FastifyAdapter().getInstance();
  await app.register(apiRequire('@fastify/rate-limit'), {
    max: req => rateLimitForPath(req.url),
    keyGenerator: req => rateLimitKeyForRequest(req.url, req.ip),
    timeWindow: 60000, skipOnError: false,
  });
  const routes = [
    ['/api/v1/auth/login', 5], ['/api/v1/address-suggestions', 60],
    ['/api/v1/address-checks', 10], ['/api/v1/leads', 10], ['/api/v1/lead-access/probe', 10],
  ];
  let calls = 0;
  for (const [path] of routes) app.post(path, async () => { calls++; return { ok: true }; });
  try {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = app.server.address().port;
    for (const [path, limit] of routes) {
      const before = calls;
      for (let i = 0; i <= limit; i++) {
        const target = i % 2 ? `http://example.test${path}?probe=${i}` : `${path}?probe=${i}`;
        const response = await post(port, target);
        assert.match(response, i < limit ? /^HTTP\/1\.1 200/ : /^HTTP\/1\.1 429/, target);
        assert.match(response, new RegExp(`x-ratelimit-limit: ${limit}\\r`, 'i'), target);
      }
      assert.equal(calls - before, limit, 'excess request must not reach handler');
      assert.equal(rateLimitKeyForRequest(`https://other.test${path}?next=1`, '192.0.2.1'), rateLimitKeyForRequest(path, '192.0.2.1'));
    }
  } finally { await app.close(); }
});

test('absolute target extraction preserves the raw path without dot or percent normalization', () => {
  for (const target of ['http://example.test/x/../api/v1/auth/login', 'http://example.test/api/v1/auth/%6cogin']) {
    assert.equal(rateLimitForPath(target), 300);
  }
  assert.equal(rateLimitForPath('HTTP://example.test/api/v1/auth/login?next=/admin'), 5);
  assert.equal(rateLimitForPath('/api/v1/admin/tariffs'), 300);
});

test('Nest API returns 429 with Retry-After when a Redis bucket is exhausted', { timeout: 90000 }, async (t) => {
  const { Controller, Get, Module, Post } = apiRequire('@nestjs/common');
  const { NestFactory } = apiRequire('@nestjs/core');
  const { FastifyAdapter } = apiRequire('@nestjs/platform-fastify');
  const IORedis = apiRequire('ioredis');
  const exec = promisify(execFile);
  const docker = async (args, timeout = 30000) => (
    await exec('docker', args, { timeout, windowsHide: true })
  ).stdout.trim();
  const container = 'astro-rate-limit-' + randomUUID().slice(0, 8);

  const limits = { RATE_LIMIT_DEFAULT_MAX: '2', RATE_LIMIT_LOGIN_MAX: '1', RATE_LIMIT_WINDOW_MS: '5000' };
  const oldLimits = Object.fromEntries(Object.keys(limits).map(key => [key, process.env[key]]));
  Object.assign(process.env, limits);
  t.after(() => {
    for (const [key, value] of Object.entries(oldLimits)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  let liveCalls = 0;
  let loginCalls = 0;
  class FixtureController {
    live() {
      liveCalls++;
      return { status: 'ok' };
    }
    login() {
      loginCalls++;
      return { status: 'ok' };
    }
  }
  Controller()(FixtureController);
  Get('health/live')(FixtureController.prototype, 'live', Object.getOwnPropertyDescriptor(FixtureController.prototype, 'live'));
  Post('auth/login')(FixtureController.prototype, 'login', Object.getOwnPropertyDescriptor(FixtureController.prototype, 'login'));
  class FixtureModule {}
  Module({ controllers: [FixtureController] })(FixtureModule);

  let redis;
  let app;
  await docker(['run', '-d', '--name', container, '--label', 'codex.test=rate-limit-650',
    '-p', '127.0.0.1::6379', 'redis:8.10.3-alpine']);
  try {
    let ready = false;
    const deadline = Date.now() + 20000;
    while (!ready && Date.now() < deadline) {
      const pong = await docker(['exec', container, 'redis-cli', 'ping'], 3000).catch(() => '');
      ready = pong === 'PONG';
      if (!ready) await delay(250);
    }
    assert.ok(ready, 'Redis fixture did not become ready');
    const address = await docker(['port', container, '6379/tcp']);
    assert.match(address, /^127\.0\.0\.1:\d+$/);
    redis = new IORedis('redis://' + address, {
      lazyConnect: true, retryStrategy: () => null, connectTimeout: 1000,
      maxRetriesPerRequest: 1, enableOfflineQueue: false,
    });
    redis.on('error', () => undefined);
    await redis.connect();

    const adapter = new FastifyAdapter();
    app = await NestFactory.create(FixtureModule, adapter, { logger: false, abortOnError: false });
    await app.register(apiRequire('@fastify/rate-limit'), createRateLimitOptions(redis));
    app.setGlobalPrefix('api/v1');
    await app.init();
    const server = adapter.getInstance();

    const live = (url = '/api/v1/health/live') => server.inject({ method: 'GET', url });
    const login = () => server.inject({ method: 'POST', url: '/api/v1/auth/login' });
    assert.equal((await live()).statusCode, 200);
    assert.equal((await live()).statusCode, 200);
    const limited = await live('/api/v1/health/live?different-query=1');
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.json().statusCode, 429);
    assert.equal(limited.headers['ratelimit-limit'], '2');
    assert.equal(limited.headers['ratelimit-remaining'], '0');
    const retryAfter = Number(limited.headers['retry-after']);
    assert.ok(Number.isInteger(retryAfter) && retryAfter > 0);
    assert.equal(liveCalls, 2);

    assert.equal((await login()).statusCode, 201);
    assert.equal((await login()).statusCode, 429);
    assert.equal(loginCalls, 1);

    await delay(retryAfter * 1000);
    assert.equal((await live()).statusCode, 200);
    assert.equal(liveCalls, 3);

    await docker(['stop', '-t', '1', container]);
    for (let attempt = 0; attempt < 50 && redis.status === 'ready'; attempt++) await delay(100);
    assert.notEqual(redis.status, 'ready');
    const unavailable = await live();
    assert.equal(unavailable.statusCode, 500);
    assert.equal(unavailable.headers['retry-after'], undefined);
    assert.equal(liveCalls, 3);
  } finally {
    try {
      await app?.close();
    } finally {
      redis?.disconnect();
      await docker(['rm', '-f', container]);
    }
  }
});
