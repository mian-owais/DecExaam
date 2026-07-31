import type { ReactNode } from "react";

export type BadgeTone = "neutral" | "success" | "danger" | "accent" | "warning";

export default function Badge({ tone = "neutral", children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}
