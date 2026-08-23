import type { ReactNode } from "react";
import Icon from "./Icon";

type IconName = Parameters<typeof Icon>[0]["name"];

export default function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: IconName;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <span className="empty-state-icon">
        <Icon name={icon} size={20} />
      </span>
      <p className="empty-state-title">{title}</p>
      <p className="empty-state-desc">{description}</p>
      {action}
    </div>
  );
}
