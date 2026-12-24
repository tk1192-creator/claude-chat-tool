// Claude の応答(SSE)を読み取る。ブラウザでそのまま動く依存なしの ES module。

const MESSAGES = {
  interrupted: '回答が途中で途切れました。',
  upstream: 'Claude 側でエラーが発生しました。時間をおいて、もう一度お試しください。',
};

export class StreamError extends Error {
  // code: "interrupted"(途中終了) または "upstream"(error イベント)
  // detail: 上流の原文。画面には出さない
  constructor(code, detail) {
    super(MESSAGES[code]);
    this.name = 'StreamError';
    this.code = code;
    this.detail = detail;
  }
}

// 本文を読み、SSE の 1 イベントごとに data を返す
async function* readData(reader) {
  const decoder = new TextDecoder();
  let buffer = '';
  let data = [];
  let done = false;

  while (!done) {
    let chunk;
    try {
      chunk = await reader.read();
    } catch (error) {
      // 利用者による停止はそのまま伝える
      if (error?.name === 'AbortError') throw error;
      throw new StreamError('interrupted', error?.message);
    }
    done = chunk.done;
    buffer += done ? decoder.decode() : decoder.decode(chunk.value, { stream: true });

    // 末尾の \r は次のチャンクが \n で始まるかもしれないので、区切りにせず残す
    const newline = done ? /\r\n|\r|\n/ : /\r\n|\r(?!$)|\n/;
    const lines = buffer.split(newline);
    buffer = lines.pop();

    for (const line of lines) {
      if (line === '') {
        if (data.length) yield data.join('\n');
        data = [];
      } else if (line.startsWith('data:')) {
        data.push(line.slice(line[5] === ' ' ? 6 : 5));
      }
      // コメント行(:)と event: などは使わない(種類は data の type で分かる)
    }
  }
}

// delta を1つ、対応するブロックに適用する(公式 SDK の組み立て方に合わせる)
function applyDelta(block, delta) {
  switch (delta?.type) {
    case 'text_delta':
      if (block.type === 'text') block.text = (block.text ?? '') + delta.text;
      break;
    case 'citations_delta':
      if (block.type === 'text') (block.citations ??= []).push(delta.citation);
      break;
    case 'thinking_delta':
      if (block.type === 'thinking') block.thinking = (block.thinking ?? '') + delta.thinking;
      break;
    case 'signature_delta':
      if (block.type === 'thinking') block.signature = delta.signature;
      break;
    case 'compaction_delta':
      // delta が最終値を持つので置き換える(content が null なら圧縮の失敗)
      if (block.type !== 'compaction') break;
      block.content = delta.content;
      if ('encrypted_content' in delta) block.encrypted_content = delta.encrypted_content;
      break;
    // 知らない delta は無視する
  }
}

// content は応答ブロックの配列。次の要求へそのまま送り返すので、受け取った項目を増減しない
export async function readClaudeStream(body, onUpdate) {
  const reader = body.getReader();
  const content = [];
  const inputJson = new Map(); // index ごとに、分割して届くツール入力を溜める
  let stopReason = null;
  let container = null;
  let usage = null;

  try {
    for await (const data of readData(reader)) {
      let event;
      try {
        event = JSON.parse(data);
      } catch (error) {
        throw new StreamError('interrupted', error.message);
      }

      switch (event?.type) {
        case 'message_start':
          container = event.message?.container?.id ?? container;
          if (event.message?.usage) usage = { ...usage, ...event.message.usage };
          break;
        case 'content_block_start':
          // JSON.parse したばかりのオブジェクトなので、そのまま持っても他と共有しない
          content[event.index] = event.content_block;
          inputJson.delete(event.index);
          onUpdate(content);
          break;
        case 'content_block_delta': {
          const block = content[event.index];
          if (!block) break;
          if (event.delta?.type === 'input_json_delta') {
            inputJson.set(event.index, (inputJson.get(event.index) ?? '') + event.delta.partial_json);
          } else {
            applyDelta(block, event.delta);
          }
          onUpdate(content);
          break;
        }
        case 'content_block_stop': {
          const json = inputJson.get(event.index);
          inputJson.delete(event.index);
          if (event.incomplete) {
            // 書きかけで打ち切られたブロックは応答に含まれない
            content.splice(event.index, 1);
          } else if (json) {
            try {
              content[event.index].input = JSON.parse(json);
            } catch (error) {
              throw new StreamError('interrupted', error.message);
            }
          }
          onUpdate(content);
          break;
        }
        case 'message_delta':
          stopReason = event.delta?.stop_reason ?? stopReason;
          container = event.delta?.container?.id ?? container;
          if (event.usage) usage = { ...usage, ...event.usage };
          break;
        case 'message_stop':
          return { content, stopReason, container, usage };
        case 'error':
          throw new StreamError('upstream', event.error?.message);
      }
    }
    throw new StreamError('interrupted');
  } finally {
    // 残りは読まないので接続を解放する(完了は待たない)
    reader.cancel().catch(() => {});
  }
}
