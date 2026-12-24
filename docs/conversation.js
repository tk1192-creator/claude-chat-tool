// 会話の履歴。画面の中だけに置き、どこにも保存しない。
// 思考の記録は、前の発言や指示が変わると無効になるため、履歴は後ろに足すだけにする。
import { cleanForHistory } from "./blocks.js";

const MAX_MESSAGES = 100; // 中継サーバー側の上限と同じ
export const MAX_RESUMES = 5; // 1 つの質問で、一時停止から再開する回数の上限

export function createConversation() {
  let done; // 確定した会話
  let turn = null; // 回答を待っている質問

  const clear = () => { done = { messages: [], system: null, tools: [], container: undefined, bytes: 0 }; turn = null; };
  const request = () => ({
    system: turn.system,
    tools: turn.tools,
    ...(turn.container && turn.tools.length ? { container: turn.container } : {}),
    messages: [...done.messages, ...turn.messages],
  });
  const append = (content, container, paused) => {
    const earlier = turn.messages.slice(1).flatMap((m) => m.content);
    const cleaned = cleanForHistory(content, { paused, earlier });
    if (cleaned.length) turn.messages.push({ role: "assistant", content: cleaned });
    if (container) turn.container = container;
  };
  clear();

  return {
    /** 質問を仮に追加し、送る内容を返す。指示は会話の最初のものを使い続ける */
    begin({ content, system, tools, bytes }) {
      turn = {
        messages: [{ role: "user", content }],
        system: done.messages.length ? done.system : system,
        tools: [...new Set([...done.tools, ...tools])],
        container: done.container,
        bytes: done.bytes + bytes,
      };
      return request();
    },
    /** 一時停止した応答を足し、続きを頼む内容を返す */
    pause(content, container) { append(content, container, true); return request(); },
    /** 回答を受け取り終えたら確定する。本文のない回答は残さない */
    commit(content, container) {
      append(content, container, false);
      const answered = turn.messages.slice(1).some((m) => m.content.some((b) => b.type === "text" && b.text.trim()));
      if (answered) done = { ...turn, messages: [...done.messages, ...turn.messages] };
      turn = null;
    },
    /** 失敗・停止したときに、質問ごと取り消す */
    rollback() { turn = null; },
    clear,
    get usedTools() { return done.tools; },
    get attachedBytes() { return done.bytes; },
    get full() { return done.messages.length + 1 + MAX_RESUMES > MAX_MESSAGES; },
  };
}
