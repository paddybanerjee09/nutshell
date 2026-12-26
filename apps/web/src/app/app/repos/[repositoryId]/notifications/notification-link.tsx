"use client";

import { Bell } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { unreadCount } from "./notification-request";
import { useInboxRefresh } from "./use-inbox-refresh";
import "./notifications.css";

export function NotificationLink({ repositoryId }: { repositoryId: string }) {
  const count = useId();
  const [unread, setUnread] = useState<number | null>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, []);
  useInboxRefresh(() => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
    void unreadCount(repositoryId, signal).then(value => {
      if (controller.signal.aborted) return;
      setUnread(value);
      request.current = null;
    });
  }, true);
  return <div className="notification-link">
    <a href={"/app/repos/" + encodeURIComponent(repositoryId) + "/notifications"} aria-describedby={count}>
      <Bell aria-hidden size={16} strokeWidth={1.5} />Notifications
    </a>
    <span id={count} role="status">{unread === undefined ? "" : unread === null ? "Unread count unavailable" : `${unread} unread`}</span>
  </div>;
}
