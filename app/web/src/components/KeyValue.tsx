import type { ReactNode } from "react";

/** A single label/value row for the key-value summary lists (session status, etc.). */
export function KeyValueRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <li className="kv-row">
      <span className="kv-key">{label}</span>
      <span className="kv-value">{children}</span>
    </li>
  );
}

export function KeyValueList({ children }: { children: ReactNode }) {
  return <ul className="kv-list">{children}</ul>;
}
