// Claude API への中継（Cloudflare Workers）
// 会話の内容と Secrets はログに出さない。
import Anthropic from '@anthropic-ai/sdk';
import { CallCounter, clientKey, DAILY_LIMIT } from './counter.js';
import { MAX_BODY_BYTES, RequestError, parseChatRequest } from './validate.js';

const MIN_PASSPHRASE_LENGTH = 16;
// 使える機能。送られた順に関係なく、この順で渡す（順が変わるとキャッシュが効かない）
const TOOLS = [
  { type: 'web_search_20260318', name: 'web_search', max_uses: 5 },
  { type: 'web_fetch_20260318', name: 'web_fetch', max_uses: 5, max_content_tokens: 30000, citations: { enabled: true } },
  { type: 'code_execution_20260521', name: 'code_execution' },
];
// 拒否されたときに API 側で別のモデルに切り替える機能は、このモデルにだけ付ける
const FALLBACK_MODELS = ['claude-opus-5-6', 'claude-sonnet-5-6'];

/** API を呼ぶ関数を作る。fetch はテストで差し替える */
export function createCallClaude({ fetch } = {}) {
  return ({ model, effort, system, tools, container, messages, env, signal }) => {
    const client = new Anthropic({
      apiKey: env.ANTHROPIC_API_KEY,
      authToken: null,
      baseURL: 'https://api.anthropic.com',
      maxRetries: 0, // 自動で再送せず、失敗はすぐ画面に返す
      logLevel: 'off', // 会話の内容をログに出さない
      fetch,
    });
    const fallback = FALLBACK_MODELS.includes(model);
    return client.beta.messages
      .create(
        {
          model,
          messages,
          max_tokens: effort === 'high' ? 32000 : 16000,
          output_config: { effort },
          // 会話の前の部分が変わって無効になった思考は、エラーにせず外す
          thinking: { type: 'adaptive', display: 'summarized', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
          cache_control: { type: 'ephemeral' }, // 会話の再送を安くする
          stream: true,
          ...(system ? { system } : {}),
          ...(tools.length ? { tools: TOOLS.filter((tool) => tools.includes(tool.name)) } : {}),
          ...(container ? { container } : {}),
          betas: ['thinking-binding-controls-2026-08-01', ...(fallback ? ['server-side-fallback-2026-07-01'] : [])],
          ...(fallback ? { fallbacks: 'default' } : {}),
        },
        { signal },
      )
      .asResponse(); // SSE を解析せず、そのまま受け取る
  };
}

/** すべての応答に付けるヘッダー。origin を渡したときだけ CORS を許可する */
function baseHeaders(origin) {
  const headers = new Headers({ 'Cache-Control': 'no-store', Vary: 'Origin' });
  if (origin) headers.set('Access-Control-Allow-Origin', origin);
  return headers;
}

function errorResponse(origin, status, code, message) {
  const headers = baseHeaders(origin);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify({ error: { code, message } }), { status, headers });
}

const TOO_LARGE = '送る内容が大きすぎます。短くするか、新しい会話を始めてください。';
const UPSTREAM_AUTH = [502, 'upstream_auth', '中継サーバーの API キーを確認してください。'];
// 上流の状態コードごとの [返す状態コード, code, 案内文]。上流の原文は返さない
const UPSTREAM_ERRORS = {
  400: [400, 'upstream_rejected', 'Claude API が内容を受け付けませんでした。添付ファイルや機能の設定を見直すか、新しい会話を始めてください。'],
  401: UPSTREAM_AUTH,
  403: UPSTREAM_AUTH,
  413: [413, 'too_large', TOO_LARGE],
  429: [429, 'rate_limited', 'API の利用が混み合っています。しばらく待ってから送り直してください。'],
  529: [503, 'overloaded', 'Claude が混み合っています。しばらく待ってから送り直してください。'],
};

function upstreamError(origin, status) {
  console.error('API の呼び出しに失敗しました', status ?? '(状態コードなし)');
  return errorResponse(origin, ...(UPSTREAM_ERRORS[status] ?? [502, 'upstream', 'Claude API の呼び出しに失敗しました。']));
}

function isConfigured(env) {
  return Boolean(
    env.ANTHROPIC_API_KEY &&
      env.ALLOWED_ORIGIN &&
      env.APP_PASSPHRASE?.length >= MIN_PASSPHRASE_LENGTH &&
      env.RATE_LIMITER &&
      env.CALL_COUNTER,
  );
}

/** 上限の内なら true。数えられないときは例外にして、通さない */
async function count(env, name, path) {
  const { status } = await env.CALL_COUNTER.get(env.CALL_COUNTER.idFromName(name)).fetch(`https://counter${path}`);
  if (status !== 204 && status !== 429) throw new Error('回数を数えられませんでした');
  return status === 204;
}

async function isWithinLimit(request, env) {
  const key = clientKey(request.headers.get('CF-Connecting-IP'));
  // 概算の制限で大半を断り、正確な制限（無料枠に 1 日の上限がある）の呼び出しを減らす
  if (!(await env.RATE_LIMITER.limit({ key })).success) return false;
  return count(env, key, '/');
}

async function sha256(text) {
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
}

/** Authorization: Bearer <encodeURIComponent(合言葉)> を確かめる */
async function isAuthorized(header, passphrase) {
  const encoded = /^Bearer (.+)$/.exec(header ?? '')?.[1];
  if (!encoded) return false;
  let given;
  try {
    given = decodeURIComponent(encoded);
  } catch {
    return false; // 不正な % 表記
  }
  // 長さをそろえてから、時間差の出ない方法で比べる
  return crypto.subtle.timingSafeEqual(await sha256(given), await sha256(passphrase));
}

/** 本文を読む。Content-Length は信用せず、上限を超えた時点でやめる */
async function readBody(request) {
  const chunks = [];
  let size = 0;
  try {
    if (request.body) {
      const reader = request.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BODY_BYTES) {
          reader.cancel().catch(() => {});
          throw new RequestError(413, 'too_large', TOO_LARGE);
        }
        chunks.push(value);
      }
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(400, 'bad_request', '本文を読み取れませんでした。');
  }
}

export function createHandler(callClaude) {
  return async function handle(request, env) {
    const origin = env.ALLOWED_ORIGIN;
    const { method } = request;

    if (new URL(request.url).pathname !== '/chat' || (method !== 'POST' && method !== 'OPTIONS')) {
      return errorResponse(origin, 404, 'not_found', '見つかりません。');
    }
    if (!isConfigured(env)) {
      return errorResponse(origin, 500, 'misconfigured', '中継サーバーの設定が足りません。');
    }
    if (request.headers.get('Origin') !== origin) {
      return errorResponse(null, 403, 'bad_origin', 'このページからは利用できません。');
    }
    if (method === 'OPTIONS') {
      const headers = baseHeaders(origin);
      headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
      headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      headers.set('Access-Control-Max-Age', '600');
      return new Response(null, { status: 204, headers });
    }

    try {
      // 合言葉の総当たりを防ぐため、回数制限を先に確かめる
      if (!(await isWithinLimit(request, env))) {
        return errorResponse(origin, 429, 'rate_limited', '送信の回数が多すぎます。1 分ほど待ってください。');
      }
      if (!(await isAuthorized(request.headers.get('Authorization'), env.APP_PASSPHRASE))) {
        return errorResponse(origin, 401, 'bad_passphrase', '合言葉が違います。');
      }

      const chat = parseChatRequest(await readBody(request));
      // 正しい合言葉と本文のときだけ数える。他人に 1 日分を使い切られないため
      if (!(await count(env, 'daily', '/daily'))) {
        return errorResponse(origin, 429, 'daily_limit', `1 日の上限（${DAILY_LIMIT} 回）に達しました。日本時間の 0 時を過ぎると使えます。`);
      }

      let upstream;
      try {
        upstream = await callClaude({ ...chat, env, signal: request.signal });
      } catch (error) {
        return upstreamError(origin, error?.status);
      }
      if (!upstream.ok) {
        upstream.body?.cancel().catch(() => {});
        return upstreamError(origin, upstream.status);
      }

      // 上流のヘッダーは content-type だけ引き継ぎ、本文はストリームのまま返す
      const headers = baseHeaders(origin);
      headers.set('Content-Type', upstream.headers.get('content-type') ?? 'text/event-stream; charset=utf-8');
      return new Response(upstream.body, { status: 200, headers });
    } catch (error) {
      if (error instanceof RequestError) {
        return errorResponse(origin, error.status, error.code, error.message);
      }
      console.error('中継サーバーの内部エラー', error?.name);
      return errorResponse(origin, 500, 'misconfigured', '中継サーバーでエラーが起きました。');
    }
  };
}

export const callClaude = createCallClaude();

export { CallCounter };
export default { fetch: createHandler(callClaude) };
