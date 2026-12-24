// 回答（Markdown）を安全な HTML にする。画像・入力欄・見た目の指定は通さない
import { Marked } from "./vendor/marked.js";
import DOMPurify from "./vendor/purify.js";

// 標準の規則では、**「語」**です のように記号と文字が接すると太字にならないため補う
const strong = {
  name: "strongJa",
  level: "inline",
  start: (src) => { const i = src.indexOf("**"); return i < 0 ? undefined : i; },
  tokenizer(src) {
    const m = /^\*\*(?![\s*])((?:`[^`\n]*`|\\.|[^`*\\]|\*(?!\*))+)\*\*(?!\*)/.exec(src);
    if (!m || /\s$/.test(m[1])) return undefined;
    return { type: "strongJa", raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
  },
  renderer(token) { return `<strong>${this.parser.parseInline(token.tokens)}</strong>`; },
};
const marked = new Marked({ gfm: true, breaks: true, extensions: [strong] });

export const toHtml = (text) => marked.parse(text);

const OPTIONS = {
  ALLOWED_TAGS: ["p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "em", "del", "code", "pre", "blockquote", "ul", "ol", "li", "table", "thead", "tbody", "tr", "th", "td", "a", "sup", "sub"],
  ALLOWED_ATTR: ["href", "align", "start"],
  ADD_URI_SAFE_ATTR: ["align", "start"], // 下の URL の検査を、この 2 つには当てはめない
  ALLOW_DATA_ATTR: false,
  ALLOWED_URI_REGEXP: /^https?:\/\//i,
  RETURN_DOM_FRAGMENT: true,
};

export function renderMarkdown(target, text) {
  const fragment = DOMPurify.sanitize(toHtml(text), OPTIONS);
  for (const a of fragment.querySelectorAll("a")) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
  target.replaceChildren(fragment);
}
