// 画面から届く本文の検査

export const MAX_BODY_BYTES = 200_000;
export const MAX_MESSAGES = 41;
export const MODELS = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'];

export class RequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const bad = (message) => new RequestError(400, 'bad_request', message);

/**
 * 本文を検査し、API に渡してよい項目だけを取り出す
 * @param {string} text
 * @returns {{model: string, messages: {role: string, content: string}[]}}
 */
export function parseChatRequest(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw bad('本文が JSON ではありません。');
  }
  const { model, messages } = data ?? {};
  if (!MODELS.includes(model)) throw bad('指定できないモデルです。');
  if (!Array.isArray(messages) || messages.length === 0) throw bad('会話がありません。');
  if (messages.length > MAX_MESSAGES) throw bad('会話が長すぎます。新しい会話を始めてください。');

  const cleaned = messages.map((message, i) => {
    const { role, content } = message ?? {};
    // user で始まり、user と assistant が交互に並ぶこと
    if (role !== (i % 2 === 0 ? 'user' : 'assistant')) throw bad('会話の順序が正しくありません。');
    if (typeof content !== 'string' || content.trim() === '') throw bad('空の発言は送れません。');
    return { role, content };
  });
  if (cleaned.at(-1).role !== 'user') throw bad('最後の発言は利用者のものにしてください。');

  return { model, messages: cleaned };
}
