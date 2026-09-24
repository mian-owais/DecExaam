import { useEffect, useRef, useState } from "react";
import Icon from "./Icon";
import { useStudentAuth } from "../studentAuth";
import { usePoll } from "../usePoll";
import { fetchNotifications, markNotificationRead, type StudentNotification } from "../testListingApi";

/**
 * Topbar notification center for a logged-in student account -- wraps the
 * already-built fetchNotifications/markNotificationRead API and
 * `notifications` table (previously just a plain list on
 * StudentDashboard.tsx) in a real dropdown, no new backend involved.
 * Renders nothing for a creator/teacher or a signed-out visitor: there's no
 * notification-writing path for teacher-facing events today.
 */
export default function NotificationBell() {
  const { student } = useStudentAuth();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<StudentNotification[] | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const refresh = () => {
    fetchNotifications()
      .then(setItems)
      .catch(() => setItems([]));
  };

  useEffect(() => {
    if (student) refresh();
  }, [student]);

  // Notifications are the other half of the same problem as the request
  // list on StudentDashboard: they are written server-side by someone else
  // (a teacher approving or rejecting), so fetching once on mount meant the
  // bell silently stayed empty until the page happened to reload. Another
  // plain Postgres read, so polling it costs no Solana RPC credits -- this
  // is an ambient badge, not the thing the student is watching for.
  // 120s, down from 30s: mounted in the layout, so it ran on every page for
  // every signed-in student, and at 30s it alone kept Neon's compute from
  // ever autosuspending.
  usePoll(refresh, 120_000, !!student);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  if (!student) return null;

  const unreadCount = (items ?? []).filter((n) => !n.readAt).length;

  const handleMarkRead = async (id: string) => {
    await markNotificationRead(id);
    setItems((prev) => prev && prev.map((n) => (n.id === id ? { ...n, readAt: new Date().toISOString() } : n)));
  };

  return (
    <div className="notification-bell" ref={containerRef}>
      <button
        type="button"
        className="notification-bell-trigger"
        onClick={() => setOpen((o) => !o)}
        aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ""}`}
      >
        <Icon name="activity" size={18} />
        {unreadCount > 0 && <span className="notification-bell-dot" />}
      </button>

      {open && (
        <>
          <div className="notification-bell-backdrop" onClick={() => setOpen(false)} />
          <div className="notification-bell-panel">
            <p className="notification-bell-title">Notifications</p>
            {items === null && <p className="hint">loading...</p>}
            {items !== null && items.length === 0 && <p className="hint">You're all caught up.</p>}
            {items !== null && items.length > 0 && (
              <ul className="notification-list">
                {items.map((n) => (
                  <li key={n.id} className={n.readAt ? "notification-read" : "notification-unread"}>
                    <span>{n.message}</span>
                    <span className="hint">{new Date(n.createdAt).toLocaleString()}</span>
                    {!n.readAt && (
                      <button type="button" onClick={() => handleMarkRead(n.id)}>
                        Mark read
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
