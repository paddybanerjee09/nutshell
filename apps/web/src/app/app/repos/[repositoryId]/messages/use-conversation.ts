import { boardCommandSchema, type BoardCommand, type BoardView } from "@nutshell/core/messaging";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { canSend, fetchRoom, orderedMessages, sendRequest, submitCommand, type GroupRequest, type SendRequest } from "./message-api";
import type { DialogState } from "./message-dialog";

type Page = { roomId: string; cursors: number[] };
type Update = { command?: BoardCommand; page?: Page; passive?: boolean };

export function useConversation(repositoryId: string, initial: BoardView) {
  const [board, setBoard] = useState<BoardView | null>(() => ({ ...initial, messages: orderedMessages(initial.messages) }));
  const [page, setPage] = useState<Page>({ roomId: initial.room.id, cursors: [] });
  const [denied, setDenied] = useState(false);
  const [operation, setOperation] = useState<"send" | "update" | null>(null);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [sidebar, setSidebar] = useState(false);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<SendRequest | null>(null);
  const [creation, setCreation] = useState<GroupRequest | null>(null);
  const participation = useRef(initial.participationId);
  const suspended = useRef(false);
  const active = useRef<{ passive: boolean; controller: AbortController } | null>(null);

  function discard() {
    setDraft("");
    setPending(null);
    setError("");
  }
  function revoke() {
    discard();
    setCreation(null);
    setDialog(null);
    setBoard(null);
    setDenied(true);
  }
  function changeDialog(next: DialogState | null) {
    setError("");
    setDialog(next);
  }
  function discardCreation() {
    setCreation(null);
    changeDialog(null);
  }

  async function update({ command, page: target = page, passive = false }: Update = {}) {
    if (denied || suspended.current || (active.current && (passive || !active.current.passive))) return;
    const switching = page.roomId !== target.roomId || (command && ["accept", "direct", "create", "leave"].includes(command.action));
    if (switching && (pending || draft.trim())) {
      setSidebar(false);
      setError("Send or discard your draft before changing conversations.");
      return;
    }
    if (command && !boardCommandSchema.safeParse(command).success) {
      setError("Check the length and remove any unsupported control characters.");
      return;
    }
    active.current?.controller.abort();
    const controller = new AbortController();
    active.current = { controller, passive };
    const scope = () => ({ repositoryId, sessionRef: initial.sessionRef,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]) });
    if (!passive) {
      setError("");
      setOperation(command?.action === "send" ? "send" : "update");
    }
    try {
      let next = target;
      if (command) {
        if (command.action === "create") setCreation(command);
        if (command.action === "send") setPending(command);
        const result = await submitCommand(scope(), command);
        if (controller.signal.aborted) return;
        if (result.status === "denied") return revoke();
        if (result.status === "ok") {
          if (command.action === "create") setCreation(null);
          if (command.action === "send") {
            discard();
            next = { roomId: command.roomId, cursors: [] };
          }
          if (switching) {
            const id = command.action === "leave" ? initial.room.id
              : command.action === "accept" ? command.roomId : result.roomId;
            if (!id) return revoke();
            next = { roomId: id, cursors: [] };
            setSidebar(false);
          }
          if (command.action !== "invite" && command.action !== "rename") setDialog(null);
        } else {
          setError(result.status === "conflict" ? "This change could not be applied. Review the latest conversation."
            : result.status === "limited" ? "Please wait a moment before trying again."
            : command.action === "send" ? "Delivery could not be confirmed. Retry to check this message safely."
            : "This change could not be confirmed. Review the conversation and try again.");
          if (command.action === "send" && result.status === "unavailable") return;
        }
      }
      const outcome = await fetchRoom(scope(), next.roomId, next.cursors.at(-1));
      if (controller.signal.aborted) return;
      if (outcome.status === "denied") return revoke();
      setPage(next);
      if (outcome.status !== "ready") {
        setBoard(null);
        setDialog(current => current?.kind === "create" ? current : null);
        return;
      }
      if (next.roomId !== page.roomId || participation.current !== outcome.board.participationId || !canSend(outcome.board)) {
        setPending(null);
        setDraft("");
        setDialog(null);
      }
      participation.current = outcome.board.participationId;
      if (next.roomId !== page.roomId) setSidebar(false);
      setBoard(outcome.board);
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setOperation(null);
      }
    }
  }

  const refresh = useEffectEvent(() => {
    if (document.visibilityState === "visible") void update({ passive: true });
  });
  useEffect(() => {
    const timer = window.setInterval(refresh, 6_000);
    function conceal() {
      // A browser history snapshot must not repaint a private conversation
      // until the restored session has passed a fresh workspace check.
      suspended.current = true;
      active.current?.controller.abort();
      active.current = null;
      flushSync(() => {
        setBoard(null);
        setOperation(null);
        setDialog(current => current?.kind === "create" ? current : null);
      });
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted || suspended.current) {
        suspended.current = false;
        refresh();
      }
    }
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("pagehide", conceal);
    window.addEventListener("pageshow", restore);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener("pagehide", conceal);
      window.removeEventListener("pageshow", restore);
      active.current?.controller.abort();
      active.current = null;
    };
  }, []);

  function send() {
    if (!board || !canSend(board) || !draft.trim()) return;
    void update({ command: sendRequest(board, draft, pending) });
  }
  return { board, page, denied, busy: operation !== null, sending: operation === "send", error, dialog,
    changeDialog, sidebar, setSidebar, creation, discardCreation, draft, setDraft, pending, discard, send, update };
}
