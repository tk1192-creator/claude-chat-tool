// 接続元ごとの正確な回数制限（Durable Object）
// Workers の ratelimits は接続のたびに別々に数えられることがあり、新しい接続を繰り返すと止まらない。
// ここでは接続元 1 つにつき 1 つのオブジェクトが、世界で 1 か所だけで数える。
export const LIMIT = 10;
export const PERIOD_MS = 60_000;

/** 数える単位。IPv6 は 1 回線で多数のアドレスを使えるため、/64 でまとめる */
export function clientKey(ip) {
  if (!ip) return 'unknown';
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.toLowerCase().split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) {
    const rest = tail ? tail.split(':') : [];
    while (groups.length + rest.length < 8) groups.push('0');
    groups.push(...rest);
  }
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

export class CallCounter {
  constructor(ctx, env, now = Date.now) {
    this.storage = ctx.storage;
    this.now = now;
  }

  async #recent(now) {
    return ((await this.storage.get('times')) ?? []).filter((time) => now - time < PERIOD_MS);
  }

  /** 通してよければ 204、上限を超えていれば 429。断った呼び出しは数えない */
  async fetch() {
    const now = this.now();
    const times = await this.#recent(now);
    if (times.length >= LIMIT) return new Response(null, { status: 429 });
    await this.storage.put('times', [...times, now]);
    if ((await this.storage.getAlarm()) === null) await this.storage.setAlarm(now + PERIOD_MS);
    return new Response(null, { status: 204 });
  }

  /** 使われなくなった記録を消す */
  async alarm() {
    const times = await this.#recent(this.now());
    if (times.length) await this.storage.setAlarm(times.at(-1) + PERIOD_MS);
    else await this.storage.deleteAll();
  }
}
