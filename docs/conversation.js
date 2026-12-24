// 会話の履歴。画面の中だけに置き、どこにも保存しない。
export const MAX_MESSAGES = 41; // 中継サーバー側の上限と同じ

export function createConversation() {
  let history = [];
  let pending = null;
  const copy = (list) => list.map((m) => ({ ...m }));

  return {
    /** 質問を仮に追加し、送信用の履歴を返す */
    begin(text) {
      pending = { role: "user", content: text };
      // 上限を超える分は、古い往復（質問と回答の 2 件）から外す
      while (history.length + 1 > MAX_MESSAGES) history = history.slice(2);
      return copy([...history, pending]);
    },
    /** 回答を受け取り終えたら、往復を確定する。空の回答は API が受け付けないため残さない */
    commit(answer) {
      if (pending && answer.trim()) history.push(pending, { role: "assistant", content: answer });
      pending = null;
    },
    /** 失敗・停止したときに質問を取り消す */
    rollback() { pending = null; },
    clear() { history = []; pending = null; },
  };
}
