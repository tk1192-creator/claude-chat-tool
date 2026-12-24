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

const okBody = (over = {}) => ({
  model: 'claude-opus-5-6',
  effort: 'medium',
  system: '',
  tools: [],
  messages: [{ role: 'user', content: 'こんにちは' }],
  ...over,
});
const parse = (over) => parseChatRequest(JSON.stringify(okBody(over)));
const user = (content) => ({ role: 'user', content });
const assistant = (content) => ({ role: 'assistant', content });
const assertBad = (over) =>
  assert.throws(() => parse(over), (e) => e instanceof RequestError && e.status === 400 && e.code === 'bad_request', JSON.stringify(over).slice(0, 200));
const turns = (n) => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'a' }));

function setup({ upstream, limit = true, count = true, daily = true, env: envOver = {} } = {}) {
  const calls = [];
  const limitKeys = [];
  const countKeys = [];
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
    CALL_COUNTER: {
      idFromName: (name) => name,
      get: (key) => ({
        fetch: async (url) => {
          countKeys.push(key);
          const result = new URL(url).pathname === '/daily' ? daily : count;
          return new Response(null, { status: typeof result === 'number' ? result : result ? 204 : 429 });
        },
      }),
    },
    ...envOver,
  };
  return { calls, limitKeys, countKeys, env, send: (opt) => handler(makeRequest(opt), env) };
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
    { CALL_COUNTER: undefined },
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

test('概算の制限をすり抜けても、正確な回数制限で 429（合言葉の確認より先）', async () => {
  const s = setup({ count: false });
  await assertError(await s.send({ auth: 'Bearer wrong' }), 429, 'rate_limited');
  await assertError(await s.send(), 429, 'rate_limited');
  assert.deepEqual(s.countKeys, ['203.0.113.7', '203.0.113.7']);
  assert.equal(s.calls.length, 0);
});

test('概算の制限で断ったら、正確な回数制限は呼ばない', async () => {
  const s = setup({ limit: false });
  await s.send();
  assert.equal(s.countKeys.length, 0);
});

test('1 日の上限を超えたら 429。API は呼ばない', async () => {
  const s = setup({ daily: false });
  const { error } = await assertError(await s.send(), 429, 'daily_limit');
  assert.match(error.message, /100 回/);
  assert.equal(s.calls.length, 0);
  assert.deepEqual(s.countKeys, ['203.0.113.7', 'daily']);
});

test('合言葉の誤りや不正な本文は、1 日の回数に数えない（他人に使い切られないため）', async () => {
  const s = setup();
  await s.send({ auth: 'Bearer wrong' });
  await s.send({ body: '{}' });
  assert.ok(!s.countKeys.includes('daily'));
});

test('回数を数えられないときは通さない', async () => {
  const s = setup({ count: 500 });
  await assertError(await s.send(), 500, 'misconfigured');
  assert.equal(s.calls.length, 0);
  await assertError(await setup({ daily: 500 }).send(), 500, 'misconfigured');
});

test('合言葉なし・誤り・不正な % 表記は 401', async () => {
  const s = setup();
  for (const auth of [null, 'Bearer wrong', 'Bearer ', `Basic ${encodeURIComponent(PASS)}`, 'Bearer %', 'Bearer %E3%81', 'Bearer %zz']) {
    await assertError(await s.send({ auth }), 401, 'bad_passphrase');
  }
  assert.equal(s.calls.length, 0);
});

test('3,000,001 バイトは 413、3,000,000 バイトは通る', async () => {
  const s = setup();
  const base = JSON.stringify(okBody({ messages: [user('@')] }));
  const sized = (n) => base.replace('@', 'a'.repeat(n - base.length + 1));
  assert.equal(Buffer.byteLength(sized(3_000_000)), 3_000_000);
  assert.equal((await s.send({ body: sized(3_000_000) })).status, 200);
  await assertError(await s.send({ body: sized(3_000_001) }), 413, 'too_large');
  // Content-Length を小さく偽っても通らない
  await assertError(await s.send({ body: sized(3_000_001), headers: { 'content-length': '10' } }), 413, 'too_large');
  assert.equal(s.calls.length, 1);
});

test('上限を超えた時点で本文の読み取りをやめる', async () => {
  let pulled = 0;
  let canceled = false;
  const body = new ReadableStream({
    pull(c) {
      pulled++;
      c.enqueue(new Uint8Array(750_000));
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
    okBody({ messages: turns(101) }),
    okBody({ messages: [null] }),
    okBody({ messages: [{ role: 'user', content: '' }] }),
    okBody({ messages: [{ role: 'user', content: ' \n　' }] }),
    okBody({ messages: [{ role: 'user', content: [] }] }),
    okBody({ messages: [{ role: 'system', content: 'a' }] }),
    okBody({ messages: [{ role: 'assistant', content: 'a' }] }),
    okBody({ messages: [{ role: 'user', content: 'a' }, { role: 'user', content: 'b' }] }),
    okBody({ messages: turns(2) }),
  ];
  for (const body of bad) await assertError(await s.send({ body }), 400, 'bad_request');
  assert.equal(s.calls.length, 0);
});

test('parseChatRequest は余分な項目を落とし、不正なら RequestError', () => {
  const parsed = parse({ system: 'x', max_tokens: 9, thinking: {}, messages: [{ role: 'user', content: 'a', extra: 1 }] });
  assert.deepEqual(parsed, {
    model: 'claude-opus-5-6',
    effort: 'medium',
    system: 'x',
    tools: [],
    container: undefined,
    messages: [{ role: 'user', content: 'a' }],
  });
  assert.equal(parse({ messages: turns(99) }).messages.length, 99);
  assert.equal(parse({ tools: ['web_search'], messages: turns(100) }).messages.length, 100);
  assertBad({ tools: ['web_search'], messages: turns(101) });
  assert.throws(() => parseChatRequest('{'), (e) => e instanceof RequestError && e.status === 400 && e.code === 'bad_request');
});

test('effort は必須で low / medium / high だけ', () => {
  for (const effort of ['low', 'medium', 'high']) assert.equal(parse({ effort }).effort, effort);
  for (const effort of [undefined, null, '', 'xhigh', 'max', 'Low', 1]) assertBad({ effort });
});

test('system は 5,000 文字以下の文字列', () => {
  assert.equal(parse({ system: '' }).system, '');
  assert.equal(parse({ system: 'あ'.repeat(5000) }).system.length, 5000);
  for (const system of [undefined, null, 1, ['a'], 'a'.repeat(5001)]) assertBad({ system });
});

test('tools は既知の名前だけの重複なしの配列', () => {
  const all = ['code_execution', 'web_search', 'web_fetch'];
  assert.deepEqual(parse({ tools: all }).tools, all);
  for (const tools of [undefined, null, 'web_search', ['bash'], ['web_search', 'web_search'], [{ name: 'web_search' }], [null]]) {
    assertBad({ tools });
  }
});

test('container は形が正しく、tools があるときだけ通す', () => {
  for (const container of ['container_01-AbC', 'a'.repeat(200)]) {
    assert.equal(parse({ tools: ['code_execution'], container }).container, container);
  }
  for (const container of ['', null, 1, 'a'.repeat(201), 'a b', 'a/b', 'a\n', 'あ']) {
    assertBad({ tools: ['code_execution'], container });
  }
  assertBad({ container: 'container_1' });
});

test('user の Block は許可した項目だけで作り直す', () => {
  const content = [
    { type: 'text', text: '見てください', cache_control: { type: 'ephemeral' }, citations: [] },
    ...['image/jpeg', 'image/png', 'image/gif', 'image/webp'].map((media_type) => ({
      type: 'image',
      source: { type: 'base64', media_type, data: 'QUJD', url: 'https://example.com/a' },
      extra: 1,
    })),
    { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'QUJD', extra: 1 }, title: 'a.pdf', context: 'x' },
    { type: 'document', source: { type: 'text', media_type: 'text/plain', data: '本文' } },
  ];
  assert.deepEqual(parse({ messages: [user(content)] }).messages[0].content, [
    { type: 'text', text: '見てください' },
    ...['image/jpeg', 'image/png', 'image/gif', 'image/webp'].map((media_type) => ({
      type: 'image',
      source: { type: 'base64', media_type, data: 'QUJD' },
    })),
    { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'QUJD' }, title: 'a.pdf' },
    { type: 'document', source: { type: 'text', media_type: 'text/plain', data: '本文' } },
  ]);
});

test('user の不正な Block は 400', () => {
  const b64 = (media_type, over = {}) => ({ type: 'base64', media_type, data: 'QUJD', ...over });
  const bad = [
    null,
    'a',
    [],
    {},
    { type: 'text' },
    { type: 'text', text: ' \n　' },
    { type: 'text', text: 1 },
    { type: 'tool_result', tool_use_id: 'x', content: 'a' },
    { type: 'thinking', thinking: 'a', signature: 'b' },
    { type: 'image' },
    { type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } },
    { type: 'image', source: { type: 'file', file_id: 'file_1' } },
    { type: 'image', source: b64('image/svg+xml') },
    { type: 'image', source: b64('image/png', { data: '' }) },
    { type: 'image', source: b64('image/png', { data: 1 }) },
    { type: 'document' },
    { type: 'document', source: { type: 'url', url: 'https://example.com/a.pdf' } },
    { type: 'document', source: { type: 'content', content: 'a' } },
    { type: 'document', source: b64('text/plain') },
    { type: 'document', source: { type: 'text', media_type: 'application/pdf', data: 'a' } },
    { type: 'document', source: { type: 'text', media_type: 'text/plain', data: '' } },
    { type: 'document', source: b64('application/pdf'), title: 1 },
  ];
  for (const block of bad) assertBad({ messages: [user([{ type: 'text', text: 'a' }, block])] });
});

test('assistant の Block は type だけ確かめて、そのまま通す', () => {
  const content = [
    { type: 'thinking', thinking: '考え', signature: 'sig' },
    { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'q' }, caller: { type: 'direct' } },
    { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: [{ type: 'web_search_result', encrypted_content: 'xx' }] },
    { type: 'text', text: '', citations: null },
  ];
  assert.deepEqual(parse({ messages: [user('a'), assistant(content), user('b')] }).messages[1].content, content);
  for (const block of [null, 'a', [], {}, { type: 1 }]) assertBad({ messages: [user('a'), assistant([block]), user('b')] });
  for (const value of [[], '', ' ', 1, null, {}]) assertBad({ messages: [user('a'), assistant(value), user('b')] });
});

test('会話の順序：assistant は連続でき、末尾にできるのは tools があるときだけ', () => {
  const tools = ['web_search'];
  const block = [{ type: 'text', text: 'a' }];
  assert.equal(parse({ messages: [user('a'), assistant(block), assistant(block), user('b')] }).messages.length, 4);
  assert.equal(parse({ tools, messages: [user('a'), assistant(block)] }).messages.length, 2);
  assert.equal(parse({ tools, messages: [user('a'), assistant(block), assistant(block)] }).messages.length, 3);
  assertBad({ messages: [user('a'), assistant(block)] });
  assertBad({ messages: [user('a'), assistant(block), assistant(block)] });
  assertBad({ tools, messages: [assistant(block), user('a')] });
  assertBad({ tools, messages: [user('a'), user('b')] });
  assertBad({ tools, messages: [user('a'), assistant(block), user('b'), user('c')] });
  assertBad({ tools, messages: [user('a'), { role: 'system', content: 'a' }] });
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
  assert.equal(s.calls[0].effort, 'medium');
  assert.equal(s.calls[0].system, '');
  assert.deepEqual(s.calls[0].tools, []);
  assert.equal(s.calls[0].container, undefined);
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

// 上流の状態コード → [返す状態コード, code, 案内文]
const UPSTREAM_ERRORS = [
  [400, 400, 'upstream_rejected', 'Claude API が内容を受け付けませんでした。添付ファイルや機能の設定を見直すか、新しい会話を始めてください。'],
  [401, 502, 'upstream_auth', '中継サーバーの API キーを確認してください。'],
  [403, 502, 'upstream_auth', '中継サーバーの API キーを確認してください。'],
  [413, 413, 'too_large', '送る内容が大きすぎます。短くするか、新しい会話を始めてください。'],
  [429, 429, 'rate_limited', 'API の利用が混み合っています。しばらく待ってから送り直してください。'],
  [529, 503, 'overloaded', 'Claude が混み合っています。しばらく待ってから送り直してください。'],
  [404, 502, 'upstream', 'Claude API の呼び出しに失敗しました。'],
  [500, 502, 'upstream', 'Claude API の呼び出しに失敗しました。'],
];

test('上流のエラーは状態ごとの案内にする（原文やキーを含めない）', async () => {
  for (const [status, want, code, message] of [...UPSTREAM_ERRORS, [undefined, 502, 'upstream', 'Claude API の呼び出しに失敗しました。']]) {
    const thrown = setup({
      upstream: () => {
        throw Object.assign(new Error(`boom ${KEY} internal-detail`), { status });
      },
    });
    const responses = [await thrown.send()];
    if (status) responses.push(await setup({ upstream: () => new Response('raw internal-detail', { status }) }).send());
    for (const res of responses) {
      const json = await assertError(res, want, code);
      assert.equal(json.error.message, message);
      assert.doesNotMatch(JSON.stringify(json), /boom|internal-detail|dummy-api-key/);
    }
  }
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

const callArgs = (over = {}) => ({ ...okBody(), env: { ANTHROPIC_API_KEY: KEY }, signal: new AbortController().signal, ...over });

async function sentRequest(over) {
  const f = fakeFetch();
  const res = await createCallClaude({ fetch: f.fetch })(callArgs(over));
  assert.equal(await res.text(), SSE);
  assert.equal(f.sent.length, 1);
  return f.sent[0];
}

const expectedBody = (model, fallback, over = {}) => ({
  model,
  messages: okBody().messages,
  max_tokens: 16000,
  output_config: { effort: 'medium' },
  thinking: { type: 'adaptive', display: 'summarized', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
  cache_control: { type: 'ephemeral' },
  stream: true,
  ...(fallback ? { fallbacks: 'default' } : {}),
  ...over,
});

test('callClaude が実際に送る本文とヘッダー', async () => {
  for (const [model, fallback] of [['claude-opus-5-6', true], ['claude-sonnet-5-6', true], ['claude-haiku-5-5', false]]) {
    const req = await sentRequest({ model });
    assert.equal(req.method, 'POST');
    assert.equal(new URL(req.url).origin + new URL(req.url).pathname, 'https://api.anthropic.com/v1/messages');
    // SDK 1.25 は apiKey を Authorization: Bearer で送る
    assert.equal(req.headers.get('authorization'), `Bearer ${KEY}`);
    assert.equal(req.headers.get('x-api-key'), null);
    assert.deepEqual(req.body, expectedBody(model, fallback));
    assert.deepEqual(
      req.headers.get('anthropic-beta').split(',').map((b) => b.trim()),
      ['thinking-binding-controls-2026-08-01', ...(fallback ? ['server-side-fallback-2026-07-01'] : [])],
    );
  }
});

test('max_tokens は high だけ 32000', async () => {
  for (const [effort, max] of [['low', 16000], ['medium', 16000], ['high', 32000]]) {
    const { body } = await sentRequest({ effort });
    assert.equal(body.max_tokens, max);
    assert.deepEqual(body.output_config, { effort });
  }
});

test('system と container は指定があるときだけ送る。tools は常に決まった順', async () => {
  const { body } = await sentRequest({
    system: '丁寧に答える',
    tools: ['code_execution', 'web_fetch', 'web_search'],
    container: 'container_1',
  });
  assert.deepEqual(
    body,
    expectedBody('claude-opus-5-6', true, {
      system: '丁寧に答える',
      container: 'container_1',
      tools: [
        { type: 'web_search_20260318', name: 'web_search', max_uses: 5 },
        { type: 'web_fetch_20260318', name: 'web_fetch', max_uses: 5, max_content_tokens: 30000, citations: { enabled: true } },
        { type: 'code_execution_20260521', name: 'code_execution' },
      ],
    }),
  );
  assert.deepEqual((await sentRequest({ tools: ['code_execution'] })).body.tools, [
    { type: 'code_execution_20260521', name: 'code_execution' },
  ]);
});

test('callClaude は中断の合図を上流に伝える', async () => {
  const ac = new AbortController();
  const f = fakeFetch();
  await createCallClaude({ fetch: f.fetch })(callArgs({ model: 'claude-haiku-5-5', signal: ac.signal }));
  ac.abort();
  assert.ok(f.sent[0].signal.aborted);
});

test('本物の SDK 経由でも上流の状態ごとの応答になる（再試行しない）', async () => {
  for (const [status, want, code] of UPSTREAM_ERRORS) {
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
