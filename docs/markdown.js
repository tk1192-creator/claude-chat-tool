// 回答（Markdown）を安全な HTML にする。画像・入力欄・見た目の指定は通さない
import { marked } from "./vendor/marked.js";
import DOMPurify from "./vendor/purify.js";

const OPTIONS = {
  ALLOWED_TAGS: ["p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "em", "del", "code", "pre", "blockquote", "ul", "ol", "li", "table", "thead", "tbody", "tr", "th", "td", "a", "sup", "sub"],
  ALLOWED_ATTR: ["href", "align", "start"],
  ADD_URI_SAFE_ATTR: ["align", "start"], // 下の URL の検査を、この 2 つには当てはめない
  ALLOW_DATA_ATTR: false,
  ALLOWED_URI_REGEXP: /^https?:\/\//i,
  RETURN_DOM_FRAGMENT: true,
};

export function renderMarkdown(target, text) {
  const fragment = DOMPurify.sanitize(marked.parse(text, { gfm: true, breaks: true }), OPTIONS);
  for (const a of fragment.querySelectorAll("a")) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
  target.replaceChildren(fragment);
}
