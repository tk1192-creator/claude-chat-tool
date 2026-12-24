// 送信前の検査と伏せ字。すべて画面の中で行い、対応表もどこにも送らない・保存しない。

// 全角の英数字と記号を半角にそろえる。1 文字を 1 文字に変えるので、位置は元の文とずれない
const fold = (s) => s.replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[‐‑–−ー]/g, "-");
const digits = (s) => s.replace(/\D/g, "").length;

// ネットマスク、ワイルドカード、自分自身を指すアドレスは、相手が分からないので残す
const isIPv4 = (s) => s.split(".").every((n) => Number(n) < 256) && !/^(0|127|255)\./.test(s);
function isIPv6(s) {
  if (s === "::" || s === "::1" || !(s.includes("::") || s.split(":").length === 8)) return false;
  try { return Boolean(new URL(`http://[${s}]/`)); } catch { return false; }
}
const RULES = [
  { kind: "メール", re: /[\w.%+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+/gi },
  { kind: "電話", re: /(?<![\d-])\+81[- ]?\(?0?\)?\d{1,4}[- ]?\d{1,4}[- ]?\d{3,4}(?![\d-])/g, ok: (s) => digits(s) >= 11 && digits(s) <= 13 },
  { kind: "電話", re: /(?<![\d-])0\d{1,4}[-(]\d{1,4}[-)]\d{3,4}(?![\d-])/g, ok: (s) => digits(s) === 10 || digits(s) === 11 },
  { kind: "電話", re: /(?<!\d)0[5789]0\d{8}(?!\d)/g },
  { kind: "IP", re: /(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?!\d|\.\d)/g, ok: isIPv4 },
  { kind: "IP", re: /(?<![\w:.])[0-9a-f:]{3,39}(?![\w:])/gi, ok: isIPv6 },
];

// パスワードやキー。( ) の部分を削除する。番号は付けず、元に戻すこともしない
export const REMOVED = "［削除］";
// 値ではないと分かるもの：伏せてある値、変数、型の名前、説明用の書き方
const NOT_VALUE = String.raw`(?!["']?(?:\*{3,}|[<$%{(\[]|(?:string|str|number|int|boolean|bool|undefined|null|none|true|false|required|optional|process|os|env|req|self|this|config|settings)\b))`;
const NAME = String.raw`(?:password|passwd|pwd|passphrase|secret|パスワ-ド|合言葉|(?:api|access|auth|refresh|client|private)[_-]?(?:key|token|secret))[\w-]{0,30}`;
const LINE = String.raw`(?!\*{3})(\S.*)$`; // 機器の設定は、値の後ろに何が続くか決まらないため行末まで消す
const SECRETS = [
  /(-----BEGIN [A-Z ]*PRIVATE KEY[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$(?![\s\S])))/dg,
  /(sk-[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9]{20,}|github_pat_\w{20,}|\bAKIA[0-9A-Z]{16}|\bAIza[\w-]{30,}|\bxox[abp]-[\w-]{10,}|\beyJ[\w-]{10,2000}\.[\w-]{10,}(?:\.[\w-]+)?)/dgi,
  new RegExp(String.raw`${NAME}["']?[ \t]{0,5}[:=][ \t]{0,5}${NOT_VALUE}"([^"\n]+)`, "dgi"),
  new RegExp(String.raw`${NAME}["']?[ \t]{0,5}[:=][ \t]{0,5}${NOT_VALUE}'([^'\n]+)`, "dgi"),
  new RegExp(String.raw`${NAME}["']?[ \t]{0,5}[:=][ \t]{0,5}${NOT_VALUE}([^\s"'][!-~]+)`, "dgi"),
  /(?:パスワ-ド|合言葉)は[ \t]{0,5}([!-~]{4,})/dg,
  /\bbearer[ \t]+([\w.~+/=-]{6,})/dgi,
  /:\/\/[^\s:/@]{1,64}:([^\s/@]{1,200})@/dg,
  // ネットワーク機器の設定
  ...[
    String.raw`^[ \t]{0,20}enable (?:secret|password) `,
    String.raw`^[ \t]{0,20}username \S+ (?:.{0,80} )?(?:secret|password) `,
    String.raw`^[ \t]{0,20}neighbor \S+ password `,
    String.raw`\b(?:password|secret) [05-9] `,
    String.raw`\bpre-shared-key `,
    String.raw`^[ \t]{0,20}snmp-server community `,
    String.raw`^[ \t]{0,20}snmp-server host \S+ `,
    String.raw`^[ \t]{0,20}snmp-server user .{0,120}?\b(?:auth|priv) `,
    String.raw`^[ \t]{0,20}(?:tacacs|radius)-server (?:.{0,80} )?key `,
    String.raw`\b(?:message-digest-key|authentication-key) `,
    String.raw`\bkey-string `,
    String.raw`\bwpa-psk (?:ascii|hex) `,
    String.raw`^[ \t]{0,20}key \d+ (?=\S+[ \t]*\r?$)`,
  ].map((head) => new RegExp(head + LINE, "dgim")),
  /\bisakmp key (?!\*{3})(\S.*?) (?:address|hostname)\b/dgi,
  /^[ \t]{0,20}password (?!\*{3})([!-~]+)[ \t]*\r?$/dgim,
  /^[ \t]{1,20}key (?!\*{3})([!-~]+)[ \t]*\r?$/dgim,
];
const LABEL = /[［[](名称|メール|電話|IP) ?([0-9０-９]+)[］\]]/g;

/** 1 行に 1 つの言葉。1 文字だけの言葉は、文章が壊れるため使わない */
export function parseWords(text) {
  return [...new Set(text.split(/\r?\n/).map((w) => w.trim()).filter((w) => [...w].length >= 2))];
}

export function createMasker() {
  const labels = new Map(); // 元の値 → 表記
  const originals = new Map(); // 表記 → 元の値
  const counts = {};

  function labelFor(kind, original, text) {
    if (labels.has(original)) return labels.get(original);
    let label;
    do {
      counts[kind] = (counts[kind] ?? 0) + 1;
      label = `［${kind}${counts[kind]}］`;
    } while (text.includes(label)); // 文章にもともとある表記は使わない
    labels.set(original, label);
    originals.set(label, original);
    return label;
  }

  return {
    /** @returns {{text: string, found: {label: string, original: string}[], removed: number}} */
    mask(text, words = []) {
      const folded = fold(text);
      const rules = [...RULES];
      if (words.length) {
        const escaped = words.map((w) => fold(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        // 言葉ごとに探し、重なったものは後でまとめる
        rules.unshift(...escaped.map((w) => ({ kind: "名称", re: new RegExp(w, "gi") })));
      }
      const spans = [];
      for (const { kind, re, ok } of rules) {
        for (const m of folded.matchAll(re)) if (!ok || ok(m[0])) spans.push({ kind, start: m.index, end: m.index + m[0].length });
      }
      for (const re of SECRETS) {
        for (const m of folded.matchAll(re)) spans.push({ secret: true, start: m.indices[1][0], end: m.indices[1][1] });
      }
      spans.sort((a, b) => a.start - b.start || b.end - a.end);
      const merged = [];
      for (const s of spans) {
        const last = merged.at(-1);
        if (last && s.start < last.end) {
          last.end = Math.max(last.end, s.end);
          last.secret ||= s.secret; // 一部でもパスワードなら、全体を消す
        }
        else merged.push({ ...s });
      }
      const found = new Map();
      let out = "";
      let at = 0;
      let removed = 0;
      for (const { kind, secret, start, end } of merged) {
        if (secret) {
          removed += 1;
          out += text.slice(at, start) + REMOVED;
          at = end;
          continue;
        }
        const original = text.slice(start, end);
        const label = labelFor(kind, original, text);
        found.set(label, original);
        out += text.slice(at, start) + label;
        at = end;
      }
      return { text: out + text.slice(at), found: [...found].map(([label, original]) => ({ label, original })), removed };
    },
    /** 画面に出すときに、元の値へ戻す */
    unmask(text) {
      if (!originals.size) return text;
      return text.replace(LABEL, (all, kind, n) => originals.get(`［${kind}${Number(fold(n))}］`) ?? all);
    },
    clear() { labels.clear(); originals.clear(); for (const k of Object.keys(counts)) delete counts[k]; },
  };
}

/** 伏せ字の表記とそれ以外に分ける（確認画面で目立たせるため） */
export function splitLabels(text) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(new RegExp(`${LABEL.source}|${REMOVED}`, "g"))) {
    if (m.index > at) out.push({ text: text.slice(at, m.index), label: false });
    out.push({ text: m[0], label: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), label: false });
  return out;
}
