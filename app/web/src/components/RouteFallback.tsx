/**
 * Shown while a lazily-imported route chunk is in flight (see App.tsx).
 *
 * Deliberately close to invisible. A chunk on a warm connection lands in
 * tens of milliseconds, and a spinner that flashes for 40ms reads as a
 * glitch rather than as progress -- so the bar below waits 120ms before
 * fading in. A fast navigation therefore shows nothing at all, while a
 * genuinely slow one (cold cache, phone on mobile data) still gets an
 * honest signal that something is happening.
 *
 * `role="status"` rather than a bare div: a screen reader gets told the
 * page is loading, which is the one case where this component has to
 * communicate something regardless of how long it lasts.
 */
export default function RouteFallback() {
  return (
    <div className="route-fallback" role="status" aria-label="Loading">
      <span className="route-fallback-bar" />
    </div>
  );
}
