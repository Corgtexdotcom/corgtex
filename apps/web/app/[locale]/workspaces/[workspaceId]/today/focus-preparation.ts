import type { FocusCopy, Intent } from "./focus-copy";
import type { FocusDetail } from "./focus-task";
import { replyAfterNote } from "@/components/world/client-reply";
import type { FocusItem } from "./focus-order";

export type Preparation = { intent: Intent; draft?: string; reason?: string };

// Consider only a complete, short statement. Never copy links, handles,
// rich text or a partial sentence into a message that can notify the team.
function statement(text: string) {
  const plain = text.trim().replace(/\.$/u, "");
  return /^[\p{L}\p{M}][\p{L}\p{M}\p{N} ’',-]{1,91}$/u.test(plain) &&
    !/\b(?:if|unless|maybe|perhaps|might|could|not|never|no|or|but|si|quizás|salvo|pero|o|u)\b/iu.test(plain)
    ? plain : undefined;
}

// These cues stay on the card. Discussion and checklist text never become
// model inputs. A reply takes precedence over an older request in the notes.
export function prepareFocus(item: FocusItem, detail: FocusDetail, t: FocusCopy, canWait: boolean): Preparation {
  const last = detail.discussion.at(-1);
  if (detail.canDiscuss && last?.sinceEdit && !last.resolved) {
    if (last.mine && canWait && last.body.trim().endsWith("?")) return { intent: "wait" };
    if (!last.mine) {
      const confirmed = last.body.trim().match(/^(?:confirmed|confirmad[oa])\s*:\s*(.+)$/iu);
      const action = confirmed && statement(confirmed[1]);
      if (detail.canEdit && action && !detail.body?.includes(action) &&
        /^(?:use|bring|send|prepare|open|check|set up|book|share|test|usar|utilizar|traer|enviar|preparar|abrir|comprobar|reservar|compartir|probar) /iu.test(action)) {
        return { intent: "note", draft: action + "." };
      }
      const waiting = last.body.trim().match(/^(?:still need to confirm|pending|falta confirmar|pendiente)\s*:\s*(.+)$/iu);
      const subject = waiting && statement(waiting[1]);
      if (subject) return { intent: "question", reason: t.pending, draft: t.confirm + subject + "?" };
      if (last.body.includes("?")) return { intent: "comment" };
    }
  }
  if (detail.canDiscuss && !last && !replyAfterNote(detail.batches, detail.updatedAt)) {
    const dependency = (detail.body?.trim() || item.title).match(/^(?:waiting (?:on|for)|awaiting|blocked by|en espera de|pendiente de recibir)\s+(.+)$/iu);
    const subject = dependency && statement(dependency[1]);
    if (subject) return { intent: "question", reason: t.pending, draft: t.followUp + subject + "?" };
  }
  if (detail.canEdit && detail.checklist.nextId) return { intent: "step" };
  if (detail.canDiscuss && last) return { intent: "comment" };
  if (detail.canDiscuss && !detail.body?.trim() && !detail.checklist.total) return { intent: "question" };
  if (item.status === "OPEN" && detail.canEdit) return { intent: "start" };
  return { intent: detail.canDiscuss ? "comment" : "edit" };
}
