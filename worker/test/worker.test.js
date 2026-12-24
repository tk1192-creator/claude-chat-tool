import test from 'node:test';
import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import worker, { createHandler, createCallClaude } from '../src/index.js';
import { parseChatRequest, RequestError } from '../src/validate.js';

// crypto.subtle.timingSafeEqual は Workers 独自なので、Node のテストでは node:crypto で代用する
crypto.subtle.timingSafeEqual ??= (a, b) => timingSafeEqual(a, b);

const ORIGIN = 'https://example.github.io';
const PASS = 'あいことば-test-passphrase';
const KEY = 'dummy-api-key';
const SSE = 'event: message_start\r\ndata: {"t":"こんにちは🎉"}\r\n\r\nevent: message_stop\ndata: {}\n\n';

const okBody = (over = {}) => ({ model: 'claude-opus-5-6', messages: [{ role: 'user', content: 'こんにちは' }], ...over });
const turns = (n) => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'a' }));

function setup({ upstream, limit = true, env: envOver = {} } = {}) {
  const calls = [];
  const limitKeys = [];
  const handler = createHandler(async (args) => {
    calls.push(args);
    if (upstream) return upstream(args);
    return new Response(SSE, { headers: { 'content-type': 'text/event-stream', 'x-secret': 'no', 'set-cookie': 'a=b' } });
  });
  const env = {
    ANTHROPIC_API_KEY: KEY,
    APP_PASSPHRASE: PASS,
    ALLOWED_ORIGIN: ORIGIN,
    RATE_LIMITER: { limit: async ({ key }) => (limitKeys.push(key), { success: limit }) },
    ...envOver,
  };
  return { calls, limitKeys, env, send: (opt) => handler(makeRequest(opt), env) };
}

function makeRequest({ method = 'POST', path = '/chat', origin = ORIGIN, auth, body = okBody(), headers = {} } = {}) {
  const h = new Headers({ 'CF-Connecting-IP': '203.0.113.7', ...headers });
  if (origin !== null) h.set('Origin', origin);
  if (auth !== null) h.set('Authorization', auth ?? `Bearer ${encodeURIComponent(PASS)}`);
  const init = { method, headers: h };
  if (method === 'POST') {
    init.body = typeof body === 'string' || body instanceof Uint8Array || body instanceof ReadableStream ? body : JSON.stringify(body);
    init.duplex = 'half';
  }
  return new Request(`https://relay.example.com${path}`, init);
}

async function assertError(res, status, code, { cors = true } = {}) {
  assert.equal(res.status, status);
  assert.equal(res.headers.get('access-control-allow-origin'), cors ? ORIGIN : null);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('vary'), 'Origin');
  const json = await res.json();
  assert.equal(json.error.code, code);
  assert.match(json.error.message, /[ぁ-んァ-ン一-龠]/);
  return json;
}

test('パスとメソッドが違えば 404', async () => {
  const s = setup();
  await assertError(await s.send({ path: '/' }), 404, 'not_found');
  await assertError(await s.send({ method: 'GET' }), 404, 'not_found');
  await assertError(await s.send({ method: 'OPTIONS', path: '/x' }), 404, 'not_found');
  assert.equal(s.calls.length, 0);
});

test('設定が足りなければ 500', async () => {
  for (const env of [
    { APP_PASSPHRASE: 'a'.repeat(15) },
    { APP_PASSPHRASE: undefined },
    { ANTHROPIC_API_KEY: undefined },
    { RATE_LIMITER: undefined },
  ]) {
    const s = setup({ env });
    await assertError(await s.send(), 500, 'misconfigured');
    assert.equal(s.calls.length, 0);
  }
  await assertError(await setup({ env: { ALLOWED_ORIGIN: '' } }).send(), 500, 'misconfigured', { cors: false });
});

test('合言葉が 16 文字ちょうどなら通る', async () => {
  const s = setup({ env: { APP_PASSPHRASE: 'a'.repeat(16) } });
  assert.equal((await s.send({ auth: `Bearer ${'a'.repeat(16)}` })).status, 200);
});

test('許可外の Origin は 403（CORS ヘッダーなし）', async () => {
  const s = setup();
  for (const origin of ['https://evil.example.com', null, `${ORIGIN}/`]) {
    await assertError(await s.send({ origin }), 403, 'bad_origin', { cors: false });
    await assertError(await s.send({ origin, method: 'OPTIONS' }), 403, 'bad_origin', { cors: false });
  }
  assert.equal(s.calls.length, 0);
  assert.equal(s.limitKeys.length, 0);
});

test('OPTIONS は 204（合言葉も回数制限も不要）', async () => {
  const s = setup({ limit: false });
  const res = await s.send({ method: 'OPTIONS', auth: null });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
  assert.match(res.headers.get('access-control-allow-methods'), /POST/);
  assert.match(res.headers.get('access-control-allow-headers'), /authorization/i);
  assert.match(res.headers.get('access-control-allow-headers'), /content-type/i);
  assert.equal(res.headers.get('vary'), 'Origin');
  assert.equal(s.limitKeys.length, 0);
});

test('回数超過は合言葉の確認より先に 429', async () => {
  const s = setup({ limit: false });
  await assertError(await s.send({ auth: 'Bearer wrong' }), 429, 'rate_limited');
  assert.deepEqual(s.limitKeys, ['203.0.113.7']);
  assert.equal(s.calls.length, 0);
});

test('合言葉なし・誤り・不正な % 表記は 401', async () => {
  const s = setup();
  for (const auth of [null, 'Bearer wrong', 'Bearer ', `Basic ${encodeURIComponent(PASS)}`, 'Bearer %', 'Bearer %E3%81', 'Bearer %zz']) {
    await assertError(await s.send({ auth }), 401, 'bad_passphrase');
  }
  assert.equal(s.calls.length, 0);
});

test('200,001 バイトは 413、200,000 バイトは通る', async () => {
  const s = setup();
  const base = JSON.stringify(okBody({ messages: [{ role: 'user', content: '' }] }));
  const sized = (n) => base.replace('""', `"${'a'.repeat(n - base.length)}"`);
  assert.equal(Buffer.byteLength(sized(200000)), 200000);
  assert.equal((await s.send({ body: sized(200000) })).status, 200);
  await assertError(await s.send({ body: sized(200001) }), 413, 'too_large');
  // Content-Length を小さく偽っても通らない
  await assertError(await s.send({ body: sized(200001), headers: { 'content-length': '10' } }), 413, 'too_large');
  assert.equal(s.calls.length, 1);
});

test('上限を超えた時点で本文の読み取りをやめる', async () => {
  let pulled = 0;
  let canceled = false;
  const body = new ReadableStream({
    pull(c) {
      pulled++;
      c.enqueue(new Uint8Array(50000));
    },
    cancel() {
      canceled = true;
    },
  });
  await assertError(await setup().send({ body }), 413, 'too_large');
  assert.ok(canceled);
  assert.ok(pulled < 10);
});

test('本文の形が不正なら 400', async () => {
  const s = setup();
  const bad = [
    'not json',
    'null',
    '[]',
    new Uint8Array([0xff, 0xfe]),
    okBody({ model: 'claude-unknown' }),
    okBody({ messages: 'x' }),
    okBody({ messages: [] }),
    okBody({ messages: turns(43) }),
    okBody({ messages: turns(42) }),
    okBody({ messages: [null] }),
    okBody({ messages: [{ role: 'user', content: '' }] }),
    okBody({ messages: [{ role: 'user', content: ' \n　' }] }),
    okBody({ messages: [{ role: 'user', content: [{ type: 'text', text: 'a' }] }] }),
    okBody({ messages: [{ role: 'system', content: 'a' }] }),
    okBody({ messages: [{ role: 'assistant', content: 'a' }] }),
    okBody({ messages: [{ role: 'user', content: 'a' }, { role: 'user', content: 'b' }] }),
    okBody({ messages: turns(2) }),
  ];
  for (const body of bad) await assertError(await s.send({ body }), 400, 'bad_request');
  assert.equal(s.calls.length, 0);
});

test('parseChatRequest は余分な項目を落とし、不正なら RequestError', () => {
  const parsed = parseChatRequest(
    JSON.stringify({ ...okBody({ messages: [{ role: 'user', content: 'a', extra: 1 }] }), system: 'x', max_tokens: 9 }),
  );
  assert.deepEqual(parsed, { model: 'claude-opus-5-6', messages: [{ role: 'user', content: 'a' }] });
  assert.equal(parseChatRequest(JSON.stringify(okBody({ messages: turns(41) }))).messages.length, 41);
  assert.throws(() => parseChatRequest('{'), (e) => e instanceof RequestError && e.status === 400 && e.code === 'bad_request');
});

test('正常時は SSE を 1 バイトも変えずに返し、上流のヘッダーは content-type だけ引き継ぐ', async () => {
  const s = setup();
  const res = await s.send();
  assert.equal(res.status, 200);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), new TextEncoder().encode(SSE));
  assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('vary'), 'Origin');
  assert.equal(res.headers.get('x-secret'), null);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal(s.calls[0].model, 'claude-opus-5-6');
  assert.deepEqual(s.calls[0].messages, okBody().messages);
  assert.equal(s.calls[0].env, s.env);
  assert.ok(s.calls[0].signal instanceof AbortSignal);
});

test('SSE は届いた分から流れる', async () => {
  let controller;
  const stream = new ReadableStream({ start: (c) => (controller = c) });
  const s = setup({ upstream: () => new Response(stream, { headers: { 'content-type': 'text/event-stream' } }) });
  const reader = (await s.send()).body.getReader();
  controller.enqueue(new TextEncoder().encode('data: 1\n\n'));
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: 1\n\n');
  controller.close();
});

test('API の例外は 502（原文やキーを含めない）、429 は 429', async () => {
  const fail = (status) =>
    setup({
      upstream: () => {
        throw Object.assign(new Error(`boom ${KEY} internal-detail`), { status });
      },
    });
  for (const status of [undefined, 400, 401, 500, 529]) {
    const json = await assertError(await fail(status).send(), 502, 'upstream');
    assert.doesNotMatch(JSON.stringify(json), /boom|internal-detail|dummy-api-key/);
  }
  await assertError(await fail(429).send(), 429, 'rate_limited');
  const s = setup({ upstream: () => new Response('raw internal-detail', { status: 500 }) });
  assert.doesNotMatch(JSON.stringify(await assertError(await s.send(), 502, 'upstream')), /internal-detail/);
});

function fakeFetch(status = 200) {
  const sent = [];
  const fetch = async (url, init) => {
    sent.push({ url: String(url), method: init.method, headers: new Headers(init.headers), body: JSON.parse(init.body), signal: init.signal });
    if (status !== 200) {
      return new Response('{"type":"error","error":{"type":"x","message":"internal-detail"}}', {
        status,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(SSE, { headers: { 'content-type': 'text/event-stream' } });
  };
  return { sent, fetch };
}

test('callClaude が実際に送る本文とヘッダー', async () => {
  const messages = okBody().messages;
  for (const [model, fallback] of [['claude-opus-5-6', true], ['claude-sonnet-5-6', true], ['claude-haiku-5-5', false]]) {
    const f = fakeFetch();
    const res = await createCallClaude({ fetch: f.fetch })({
      model,
      messages,
      env: { ANTHROPIC_API_KEY: KEY },
      signal: new AbortController().signal,
    });
    assert.equal(await res.text(), SSE);
    assert.equal(f.sent.length, 1);
    const [req] = f.sent;
    assert.equal(req.method, 'POST');
    assert.equal(new URL(req.url).origin + new URL(req.url).pathname, 'https://api.anthropic.com/v1/messages');
    // SDK 1.25 は apiKey を Authorization: Bearer で送る
    assert.equal(req.headers.get('authorization'), `Bearer ${KEY}`);
    assert.equal(req.headers.get('x-api-key'), null);
    assert.deepEqual(req.body, {
      model,
      messages,
      max_tokens: 16000,
      output_config: { effort: 'medium' },
      stream: true,
      ...(fallback ? { fallbacks: 'default' } : {}),
    });
    assert.equal(req.headers.get('anthropic-beta'), fallback ? 'server-side-fallback-2026-07-01' : null);
  }
});

test('callClaude は中断の合図を上流に伝える', async () => {
  const ac = new AbortController();
  const f = fakeFetch();
  await createCallClaude({ fetch: f.fetch })({ model: 'claude-haiku-5-5', messages: okBody().messages, env: { ANTHROPIC_API_KEY: KEY }, signal: ac.signal });
  ac.abort();
  assert.ok(f.sent[0].signal.aborted);
});

test('本物の SDK 経由でも上流の 429 は 429、他は 502（再試行しない）', async () => {
  for (const [status, want, code] of [[429, 429, 'rate_limited'], [500, 502, 'upstream'], [401, 502, 'upstream']]) {
    const f = fakeFetch(status);
    const { env } = setup();
    const res = await createHandler(createCallClaude({ fetch: f.fetch }))(makeRequest(), env);
    const json = await assertError(res, want, code);
    assert.doesNotMatch(JSON.stringify(json), /internal-detail/);
    assert.equal(f.sent.length, 1);
  }
});

test('default export は fetch ハンドラ', () => {
  assert.equal(typeof worker.fetch, 'function');
});
