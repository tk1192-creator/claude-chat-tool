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

export async function readClaudeStream(body, onText) {
  const reader = body.getReader();
  let stopReason = null;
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
          if (event.message?.usage) usage = { ...usage, ...event.message.usage };
          break;
        case 'content_block_delta':
          if (event.delta?.type === 'text_delta') onText(event.delta.text);
          break;
        case 'message_delta':
          stopReason = event.delta?.stop_reason ?? stopReason;
          if (event.usage) usage = { ...usage, ...event.usage };
          break;
        case 'message_stop':
          return { stopReason, usage };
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
