import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import Icon from "./Icon";

type IconName = Parameters<typeof Icon>[0]["name"];

function TileInner({ icon, title, description }: { icon: IconName; title: string; description?: ReactNode }) {
  return (
    <>
      <span className="tile-icon">
        <Icon name={icon} size={20} />
      </span>
      <span className="tile-title">{title}</span>
      {description && <span className="tile-desc">{description}</span>}
    </>
  );
}

export function TileLink({
  to,
  icon,
  title,
  description,
}: {
  to: string;
  icon: IconName;
  title: string;
  description?: ReactNode;
}) {
  return (
    <Link to={to} className="tile">
      <TileInner icon={icon} title={title} description={description} />
    </Link>
  );
}

export function TileButton({
  onClick,
  disabled,
  icon,
  title,
  description,
}: {
  onClick: () => void;
  disabled?: boolean;
  icon: IconName;
  title: string;
  description?: ReactNode;
}) {
  return (
    <button type="button" className="tile" onClick={onClick} disabled={disabled}>
      <TileInner icon={icon} title={title} description={description} />
    </button>
  );
}

export function TileGrid({ children }: { children: ReactNode }) {
  return <div className="tile-grid">{children}</div>;
}
