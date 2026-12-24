import test from 'node:test';
import assert from 'node:assert/strict';
import { readClaudeStream, StreamError } from '../docs/sse.js';

const enc = new TextEncoder();

// 1件分のSSEイベントを組み立てる
const ev = (data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;
const start = (usage) => ev({ type: 'message_start', message: { usage } });
const blockStart = (index, content_block) => ev({ type: 'content_block_start', index, content_block });
const blockDelta = (index, d) => ev({ type: 'content_block_delta', index, delta: d });
const blockStop = (index, extra) => ev({ type: 'content_block_stop', index, ...extra });
const textStart = blockStart(0, { type: 'text', text: '' });
const text = (t) => blockDelta(0, { type: 'text_delta', text: t });
const delta = (stop_reason, usage) => ev({ type: 'message_delta', delta: { stop_reason }, usage });
const stop = ev({ type: 'message_stop' });

// チャンク列を流す偽の本文。fail があれば最後に読み取り例外を起こす
function fakeBody(chunks, { fail, keepOpen = false } = {}) {
  const state = { cancelled: false };
  let i = 0;
  const body = new ReadableStream({
    pull(c) {
      if (i < chunks.length) {
        const chunk = chunks[i++];
        c.enqueue(typeof chunk === 'string' ? enc.encode(chunk) : chunk);
      } else if (fail) c.error(fail);
      else if (!keepOpen) c.close();
    },
    cancel() { state.cancelled = true; },
  });
  return { body, state };
}

async function read(chunks, options) {
  const { body, state } = fakeBody(chunks, options);
  const result = await readClaudeStream(body, () => {});
  const out = result.content.map((b) => b.text ?? '').join('');
  return { out, result, state };
}

const bytewise = (s) => Array.from(enc.encode(s), (b) => Uint8Array.of(b));
const isStreamError = (code) => (e) => e instanceof StreamError && e.code === code;

const whole = start({ input_tokens: 10, output_tokens: 1 }) + textStart + text('こんにちは') + text('🎉')
  + delta('end_turn', { output_tokens: 7 }) + stop;

test('1バイトずつ分割しても文字化けしない', async () => {
  const { out, result } = await read(bytewise(whole));
  assert.equal(out, 'こんにちは🎉');
  assert.deepEqual(result, {
    content: [{ type: 'text', text: 'こんにちは🎉' }],
    stopReason: 'end_turn',
    container: null,
    usage: { input_tokens: 10, output_tokens: 7 },
  });
});

test('CRLF区切りはチャンクの境目で分かれても読める', async () => {
  const crlf = whole.replaceAll('\n', '\r\n');
  assert.equal((await read(bytewise(crlf))).out, 'こんにちは🎉');
  assert.equal((await read([crlf])).out, 'こんにちは🎉');
});

test('未知の delta、ping、未知の種類、コメント行は無視する', async () => {
  const { out, result } = await read([
    ': keep-alive\n\n',
    ev({ type: 'ping' }),
    textStart,
    blockDelta(0, { type: 'future_delta', text: '無視' }),
    ev({ type: 'future_event' }),
    ': コメント\n' + text('本文'),
    stop,
  ]);
  assert.equal(out, '本文');
  assert.deepEqual(result, { content: [{ type: 'text', text: '本文' }], stopReason: null, container: null, usage: null });
});

test('複数の data 行は改行で連結する', async () => {
  const chunks = [textStart, 'data: {"type":"content_block_delta","index":0,\ndata:"delta":{"type":"text_delta","text":"分割"}}\n\n', stop];
  assert.equal((await read(chunks)).out, '分割');
});

test('max_tokens と refusal を返す', async () => {
  for (const reason of ['max_tokens', 'refusal']) {
    assert.equal((await read([delta(reason), stop])).result.stopReason, reason);
  }
});

test('message_stop 前の終了は interrupted', async () => {
  let out = '';
  const { body } = fakeBody([textStart, text('途中'), 'data: {"type":"message_stop"}']);
  await assert.rejects(readClaudeStream(body, (c) => { out = c[0].text; }), isStreamError('interrupted'));
  assert.equal(out, '途中');
});

test('error イベントは upstream。原文は detail に入れ、reader を cancel する', async () => {
  const { body, state } = fakeBody(
    [ev({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })],
    { keepOpen: true },
  );
  await assert.rejects(readClaudeStream(body, () => {}), (e) => {
    assert.ok(isStreamError('upstream')(e));
    assert.equal(e.detail, 'Overloaded');
    assert.doesNotMatch(e.message, /Overloaded/);
    assert.match(e.message, /[ぁ-ん]/);
    return true;
  });
  assert.equal(state.cancelled, true);
});

test('壊れた JSON は interrupted で、reader を cancel する', async () => {
  const { body, state } = fakeBody(['data: {こわれた\n\n'], { keepOpen: true });
  await assert.rejects(readClaudeStream(body, () => {}), isStreamError('interrupted'));
  assert.equal(state.cancelled, true);
});

test('onUpdate の例外はそのまま投げ、reader を cancel する', async () => {
  const boom = new Error('表示の失敗');
  const { body, state } = fakeBody([textStart], { keepOpen: true });
  await assert.rejects(readClaudeStream(body, () => { throw boom; }), (e) => e === boom);
  assert.equal(state.cancelled, true);
});

test('AbortError は包まずに投げる', async () => {
  const abort = new DOMException('停止', 'AbortError');
  await assert.rejects(read([text('あ')], { fail: abort }), (e) => e === abort);
});

test('ほかの読み取り例外は interrupted', async () => {
  await assert.rejects(read([text('あ')], { fail: new TypeError('network') }), isStreamError('interrupted'));
});

// 思考 → サーバーツール → 検索結果 → 引用付き本文の順の応答
const thinkingBlock = { type: 'thinking', thinking: '', signature: '' };
const toolBlock = { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: {}, caller: { type: 'direct' } };
const resultBlock = {
  type: 'web_search_tool_result',
  tool_use_id: 'srvtoolu_1',
  content: [{ type: 'web_search_result', url: 'https://example.com', title: '架空の天気', encrypted_content: 'abc', page_age: null }],
  future_field: { keep: true },
};
const cite = (n) => ({ type: 'web_search_result_location', url: 'https://example.com', cited_text: `引用${n}`, encrypted_index: `i${n}` });
const search = [
  ev({ type: 'message_start', message: { container: null, usage: { input_tokens: 5, output_tokens: 1 } } }),
  blockStart(0, thinkingBlock),
  blockDelta(0, { type: 'thinking_delta', thinking: '天気を' }),
  blockDelta(0, { type: 'thinking_delta', thinking: '調べる🔍' }),
  blockDelta(0, { type: 'signature_delta', signature: 'sig==' }),
  blockStop(0),
  blockStart(1, toolBlock),
  blockDelta(1, { type: 'input_json_delta', partial_json: '' }),
  blockDelta(1, { type: 'input_json_delta', partial_json: '{"query":"東京の' }),
  blockDelta(1, { type: 'input_json_delta', partial_json: '天気☀️"}' }),
  blockStop(1),
  blockStart(2, resultBlock),
  blockStop(2),
  blockStart(3, { type: 'text', text: '', citations: null }),
  blockDelta(3, { type: 'citations_delta', citation: cite(1) }),
  blockDelta(3, { type: 'text_delta', text: '晴れです🌞' }),
  blockDelta(3, { type: 'citations_delta', citation: cite(2) }),
  blockStop(3),
  blockStart(4, { type: 'text', text: '' }),
  blockDelta(4, { type: 'citations_delta', citation: cite(3) }),
  blockStop(4),
  ev({ type: 'message_delta', delta: { stop_reason: 'pause_turn', container: { id: 'container_1', expires_at: 'x' } }, usage: { output_tokens: 9 } }),
  stop,
].join('');

test('思考、サーバーツール、検索結果、引用を1バイト分割でもそのまま組み立てる', async () => {
  const { result } = await read(bytewise(search));
  assert.deepEqual(result, {
    content: [
      { type: 'thinking', thinking: '天気を調べる🔍', signature: 'sig==' },
      { ...toolBlock, input: { query: '東京の天気☀️' } },
      resultBlock,
      { type: 'text', text: '晴れです🌞', citations: [cite(1), cite(2)] },
      { type: 'text', text: '', citations: [cite(3)] },
    ],
    stopReason: 'pause_turn',
    container: 'container_1',
    usage: { input_tokens: 5, output_tokens: 9 },
  });
});

test('start、delta、stop のたびに onUpdate を呼び、同じ配列を渡す', async () => {
  const seen = [];
  const { body } = fakeBody([textStart, text('あ'), text('い'), blockStop(0), stop]);
  const { content } = await readClaudeStream(body, (c) => seen.push([c, c[0].text]));
  assert.deepEqual(seen.map(([, t]) => t), ['', 'あ', 'あい', 'あい']);
  assert.ok(seen.every(([c]) => c === content));
});

test('container は後から来た値を優先し、null では消さない', async () => {
  const first = ev({ type: 'message_start', message: { container: { id: 'c1' } } });
  const later = (container) => ev({ type: 'message_delta', delta: { stop_reason: 'end_turn', container } });
  assert.equal((await read([first, stop])).result.container, 'c1');
  assert.equal((await read([first, later(null), stop])).result.container, 'c1');
  assert.equal((await read([first, later({ id: 'c2' }), stop])).result.container, 'c2');
});

test('入力の JSON が空なら開始時の input のまま', async () => {
  const { result } = await read([
    blockStart(0, { type: 'tool_use', id: 't', name: 'n', input: {} }),
    blockDelta(0, { type: 'input_json_delta', partial_json: '' }),
    blockStop(0),
    stop,
  ]);
  assert.deepEqual(result.content, [{ type: 'tool_use', id: 't', name: 'n', input: {} }]);
});

test('壊れた入力 JSON は interrupted で、reader を cancel する', async () => {
  const { body, state } = fakeBody(
    [blockStart(0, toolBlock), blockDelta(0, { type: 'input_json_delta', partial_json: '{"query":' }), blockStop(0)],
    { keepOpen: true },
  );
  await assert.rejects(readClaudeStream(body, () => {}), isStreamError('interrupted'));
  assert.equal(state.cancelled, true);
});

test('compaction_delta は content を置き換え、encrypted_content は来たときだけ設定する', async () => {
  const { result } = await read([
    blockStart(0, { type: 'compaction', content: null }),
    blockDelta(0, { type: 'compaction_delta', content: '要約', encrypted_content: 'enc' }),
    blockStop(0),
    blockStart(1, { type: 'compaction', content: null }),
    blockDelta(1, { type: 'compaction_delta', content: '要約2' }),
    blockStop(1),
    stop,
  ]);
  assert.deepEqual(result.content, [
    { type: 'compaction', content: '要約', encrypted_content: 'enc' },
    { type: 'compaction', content: '要約2' },
  ]);
});

test('incomplete のブロックは content から外し、同じ index の次のブロックを置く', async () => {
  const fallback = { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } };
  const { result } = await read([
    blockStart(0, toolBlock),
    blockDelta(0, { type: 'input_json_delta', partial_json: '{"qu' }),
    blockStop(0, { incomplete: true }),
    blockStart(0, fallback),
    blockStop(0),
    stop,
  ]);
  assert.deepEqual(result.content, [fallback]);
});
