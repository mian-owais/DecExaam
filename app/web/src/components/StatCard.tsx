import Icon from "./Icon";

type IconName = Parameters<typeof Icon>[0]["name"];

export default function StatCard({
  icon,
  value,
  label,
  tone = "neutral",
  onClick,
}: {
  icon: IconName;
  value: string | number;
  label: string;
  tone?: "neutral" | "accent" | "success" | "warning" | "danger";
  onClick?: () => void;
}) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      type={onClick ? "button" : undefined}
      className={`stat-card stat-card-${tone}${onClick ? " stat-card-clickable" : ""}`}
      onClick={onClick}
    >
      <span className="stat-card-icon">
        <Icon name={icon} size={18} />
      </span>
      <span className="stat-card-value">{value}</span>
      <span className="stat-card-label">{label}</span>
    </Tag>
  );
}
