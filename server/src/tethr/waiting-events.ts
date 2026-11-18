// Phase 35: "something that waits on a person changed". The stores that hold
// cards, questions and checklists say so here, and the living "waiting on you"
// Slack message (slack-waiting.ts) listens. No imports, so any store can call it
// without an import cycle.
//
// `loud` names an item that is new and should reach its person (a card an agent
// raised, a question it asked): their message is posted again, once per batch.
// Anything else (a decision, an answer, an item a person just made in front of
// them) only updates what is already there.

export interface WaitingChange {
  /** A new item that should reach its person on Slack. */
  loud?: string;
}

type Listener = (companyId: string, change: WaitingChange) => void;

const listeners = new Set<Listener>();

export function onWaitingChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function waitingChanged(companyId: string, change: WaitingChange = {}): void {
  for (const listener of listeners) {
    try {
      listener(companyId, change);
    } catch {
      // A listener's trouble never fails the store that changed.
    }
  }
}
