// 画面から届く本文の検査

export const MAX_BODY_BYTES = 3_000_000;
export const MAX_MESSAGES = 100;
export const MODELS = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'];
const EFFORTS = ['low', 'medium', 'high'];
const TOOL_NAMES = ['web_search', 'web_fetch', 'code_execution'];
const MAX_SYSTEM_LENGTH = 5000;
const CONTAINER_PATTERN = /^[\w-]{1,200}$/;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

export class RequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const bad = (message) => new RequestError(400, 'bad_request', message);

const isText = (value) => typeof value === 'string' && value.trim() !== '';
const isData = (value) => typeof value === 'string' && value !== '';

/** 利用者の Block は、許可した項目だけで作り直す（URL 参照などは通さない） */
function cleanUserBlock(block) {
  const { type, text, source, title } = block ?? {};
  if (type === 'text' && isText(text)) return { type, text };

  const { type: sourceType, media_type, data } = source ?? {};
  if ((type === 'image' || type === 'document') && isData(data)) {
    const cleaned = { type, source: { type: sourceType, media_type, data } };
    if (type === 'image' && sourceType === 'base64' && IMAGE_TYPES.includes(media_type)) return cleaned;
    if (
      type === 'document' &&
      ((sourceType === 'base64' && media_type === 'application/pdf') ||
        (sourceType === 'text' && media_type === 'text/plain'))
    ) {
      if (title === undefined) return cleaned;
      if (typeof title === 'string') return { ...cleaned, title };
    }
  }
  throw bad('送れない内容が含まれています。');
}

/** 回答の Block は API に返すため、形だけ確かめて中身は変えない */
function checkAssistantBlock(block) {
  if (typeof block?.type !== 'string') throw bad('会話の内容が正しくありません。');
  return block;
}

function cleanContent(role, content) {
  if (isText(content)) return content;
  if (!Array.isArray(content) || content.length === 0) throw bad('空の発言は送れません。');
  return content.map(role === 'user' ? cleanUserBlock : checkAssistantBlock);
}

/**
 * 本文を検査し、API に渡してよい項目だけを取り出す
 * @param {string} text
 * @returns {{model: string, effort: string, system: string, tools: string[], container: string|undefined,
 *   messages: {role: string, content: string|object[]}[]}}
 */
export function parseChatRequest(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw bad('本文が JSON ではありません。');
  }
  const { model, effort, system, tools, container, messages } = data ?? {};
  if (!MODELS.includes(model)) throw bad('指定できないモデルです。');
  if (!EFFORTS.includes(effort)) throw bad('指定できない思考の深さです。');
  if (typeof system !== 'string' || system.length > MAX_SYSTEM_LENGTH) throw bad('共通の指示が長すぎるか、形が正しくありません。');
  if (!Array.isArray(tools) || !tools.every((name) => TOOL_NAMES.includes(name)) || new Set(tools).size !== tools.length) {
    throw bad('指定できない機能です。');
  }
  // コード実行の環境の引き継ぎは、機能を使う会話でだけ認める
  if (container !== undefined && !(typeof container === 'string' && CONTAINER_PATTERN.test(container) && tools.length > 0)) {
    throw bad('実行環境の指定が正しくありません。新しい会話を始めてください。');
  }
  if (!Array.isArray(messages) || messages.length === 0) throw bad('会話がありません。');
  if (messages.length > MAX_MESSAGES) throw bad('会話が長すぎます。新しい会話を始めてください。');

  const cleaned = messages.map((message, i) => {
    const { role, content } = message ?? {};
    // user で始まり、user は続けない。assistant は中断した回答の再開で続くことがある
    const ordered = role === 'user' ? messages[i - 1]?.role !== 'user' : role === 'assistant' && i > 0;
    if (!ordered) throw bad('会話の順序が正しくありません。');
    return { role, content: cleanContent(role, content) };
  });
  if (cleaned.at(-1).role !== 'user' && tools.length === 0) throw bad('最後の発言は利用者のものにしてください。');

  return { model, effort, system, tools, container, messages: cleaned };
}
