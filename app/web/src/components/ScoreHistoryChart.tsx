import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export type ScorePoint = {
  /** X-axis label -- a test name, already truncated by the caller if needed. */
  label: string;
  /** 0..100. */
  pct: number;
  /** Shown in the tooltip below the label, e.g. "avg of 24 scored" or "17/20 · certified 12 Mar 2026". */
  detail: string;
  tone: "success" | "warning" | "danger";
};

type TooltipPayload = { payload: ScorePoint };

// Same tone vocabulary as scoreTone() (ResultsPage.tsx) and Badge's tones --
// reads the actual theme tokens rather than hardcoding hex, so a chart bar
// and its equivalent Badge always agree on what "success" looks like.
const TONE_COLOR: Record<ScorePoint["tone"], string> = {
  success: "var(--success)",
  warning: "var(--warning)",
  danger: "var(--danger)",
};

function ScoreTooltip({ active, payload }: { active?: boolean; payload?: TooltipPayload[] }) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0].payload;
  return (
    <div className="score-chart-tooltip">
      <p className="score-chart-tooltip-label">{point.label}</p>
      <p className="score-chart-tooltip-value">{Math.round(point.pct)}%</p>
      <p className="score-chart-tooltip-detail">{point.detail}</p>
    </div>
  );
}

/**
 * One bar per test, score percentage, oldest -> newest (caller's order is
 * used as-is). Deliberately categorical on the X axis, not temporal: there
 * is no honest continuous time axis available anywhere in this app's data
 * -- `TestSession` has no creation timestamp, `CandidateSubmission`'s
 * per-question timestamps are seconds-since-`start_time` not wall clock,
 * and `Certificate.issued_at` only exists for the certified subset.
 * Ordering by it is honest; *spacing* bars by it would silently imply a
 * timeline this data can't actually support.
 *
 * The Y axis is a FIXED [0,100] domain -- not recharts' auto-domain, which
 * would render two scores as different as 62% and 64% as a chasm. Reads
 * honestly at any score spread, including all-zero.
 *
 * Callers should not mount this at all when `points` is empty (render an
 * `EmptyState` instead) -- keeps the recharts chunk out of the network
 * entirely for anyone with no history yet.
 */
export default function ScoreHistoryChart({ points }: { points: ScorePoint[] }) {
  return (
    <div className="score-chart">
      {/* 330, not 260: the angled axis below reserves 100px of that for
          labels, so keeping the old total would have shrunk the plot area
          itself by more than a third. */}
      <ResponsiveContainer width="100%" height={330}>
        {/* left: -4, not -12. The negative inset trims the gap recharts
            leaves beside the Y axis, but at -12 it pulled the axis band
            far enough left that the widest tick, "100%", overflowed the
            SVG by 4px and rendered as ".00%". Pre-existing, and unrelated
            to the angled X labels below -- just visible in the same
            chart. */}
        <BarChart data={points} margin={{ top: 8, right: 12, left: -4, bottom: 8 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
          {/*
            Angled ticks. Horizontal labels have only the bar's own width
            to live in, which forced a truncation at 11 characters -- most
            real test names died there ("FIA Inspect…", "Credits Opt…"),
            so identifying a bar meant hovering it or reading the table
            further down the page. Rotating buys roughly three times the
            room per label, since each one now runs diagonally across its
            neighbours' space instead of competing for it.

            -35 degrees with `textAnchor="end"` anchors each label's tail
            under its own bar, so a label always points at the bar it
            belongs to. `height` reserves the vertical space the rotated
            text needs; without it recharts clips the labels at the
            container edge. The cap stays -- a genuinely long name still
            has to end somewhere -- but at 24 characters it now falls
            outside almost every real title, and the tooltip carries the
            full string regardless.
          */}
          <XAxis
            dataKey="label"
            interval={0}
            angle={-35}
            textAnchor="end"
            /* 100px is measured, not guessed: a 24-character label at
               11px is ~130px long, and at 35 degrees that projects to
               ~75px of vertical extent, plus the tick mark and margin.
               Reserving less clipped the longest labels against the
               bottom of the SVG -- recharts does not grow the axis band
               to fit its own text. */
            height={100}
            tickMargin={8}
            tick={{ fill: "var(--text-faint)", fontSize: 11 }}
            tickFormatter={(label: string) => (label.length > 25 ? `${label.slice(0, 24)}…` : label)}
          />
          <YAxis
            domain={[0, 100]}
            ticks={[0, 25, 50, 75, 100]}
            unit="%"
            tick={{ fill: "var(--text-faint)", fontSize: 11 }}
            width={44}
          />
          <Tooltip content={<ScoreTooltip />} cursor={{ fill: "var(--surface-2)" }} />
          <Bar dataKey="pct" radius={[4, 4, 0, 0]} maxBarSize={48}>
            {points.map((point, i) => (
              // style, not the bare `fill` attribute -- fill is an SVG CSS
              // property, and var() only resolves reliably through `style`,
              // not consistently through a plain presentation attribute.
              <Cell key={i} style={{ fill: TONE_COLOR[point.tone] }} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
