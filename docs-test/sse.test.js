import test from 'node:test';
import assert from 'node:assert/strict';
import { readClaudeStream, StreamError } from '../docs/sse.js';

const enc = new TextEncoder();

// 1件分のSSEイベントを組み立てる
const ev = (data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;
const start = (usage) => ev({ type: 'message_start', message: { usage } });
const text = (t) => ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } });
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
  let out = '';
  const result = await readClaudeStream(body, (s) => { out += s; });
  return { out, result, state };
}

const bytewise = (s) => Array.from(enc.encode(s), (b) => Uint8Array.of(b));
const isStreamError = (code) => (e) => e instanceof StreamError && e.code === code;

const whole = start({ input_tokens: 10, output_tokens: 1 }) + text('こんにちは') + text('🎉')
  + delta('end_turn', { output_tokens: 7 }) + stop;

test('1バイトずつ分割しても文字化けしない', async () => {
  const { out, result } = await read(bytewise(whole));
  assert.equal(out, 'こんにちは🎉');
  assert.deepEqual(result, { stopReason: 'end_turn', usage: { input_tokens: 10, output_tokens: 7 } });
});

test('CRLF区切りはチャンクの境目で分かれても読める', async () => {
  const crlf = whole.replaceAll('\n', '\r\n');
  assert.equal((await read(bytewise(crlf))).out, 'こんにちは🎉');
  assert.equal((await read([crlf])).out, 'こんにちは🎉');
});

test('text_delta 以外、ping、未知の種類、コメント行は無視する', async () => {
  const { out, result } = await read([
    ': keep-alive\n\n',
    ev({ type: 'ping' }),
    ev({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '秘密' } }),
    ev({ type: 'future_event' }),
    ': コメント\n' + text('本文'),
    stop,
  ]);
  assert.equal(out, '本文');
  assert.deepEqual(result, { stopReason: null, usage: null });
});

test('複数の data 行は改行で連結する', async () => {
  const chunks = ['data: {"type":"content_block_delta",\ndata:"delta":{"type":"text_delta","text":"分割"}}\n\n', stop];
  assert.equal((await read(chunks)).out, '分割');
});

test('max_tokens と refusal を返す', async () => {
  for (const reason of ['max_tokens', 'refusal']) {
    assert.equal((await read([delta(reason), stop])).result.stopReason, reason);
  }
});

test('message_stop 前の終了は interrupted', async () => {
  let out = '';
  const { body } = fakeBody([text('途中'), 'data: {"type":"message_stop"}']);
  await assert.rejects(readClaudeStream(body, (s) => { out += s; }), isStreamError('interrupted'));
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

test('onText の例外はそのまま投げ、reader を cancel する', async () => {
  const boom = new Error('表示の失敗');
  const { body, state } = fakeBody([text('あ')], { keepOpen: true });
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
