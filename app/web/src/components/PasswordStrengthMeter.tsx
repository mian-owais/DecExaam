import { passwordStrength } from "../idFormat";

const COLORS = ["#e5484d", "#f5a524", "#f5d90a", "#30a46c", "#18794e"];

export default function PasswordStrengthMeter({ password }: { password: string }) {
  if (!password) return null;
  const { score, label } = passwordStrength(password);

  return (
    <div className="password-strength" aria-live="polite">
      <div className="password-strength-bars">
        {[0, 1, 2, 3, 4].map((i) => (
          <span
            key={i}
            className="password-strength-bar"
            style={{ background: i <= score ? COLORS[score] : undefined }}
          />
        ))}
      </div>
      <span className="hint">{label}</span>
    </div>
  );
}
