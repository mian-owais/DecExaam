/**
 * Stands in for a TrendGraphs chart while recharts is still downloading
 * (see the lazy imports in pages/Login.tsx).
 *
 * The height matters more than the appearance: it matches
 * `.chart-card-wrapper`'s min-height so the surrounding grid is laid out
 * at its final size from the first paint. Without that, four charts
 * resolving at once would shove everything below them down the page --
 * the reader loses their place mid-sentence, and it counts against the
 * page's layout-shift score.
 */
export default function ChartPlaceholder({ height = 600 }: { height?: number }) {
  return <div className="chart-placeholder" style={{ minHeight: height }} aria-hidden="true" />;
}
