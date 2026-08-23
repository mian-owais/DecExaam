/** A single pulsing placeholder block -- no loading-placeholder pattern existed anywhere in the app before this (every other page just renders literal "loading..." text). */
export default function Skeleton({
  width = "100%",
  height = 16,
}: {
  width?: number | string;
  height?: number | string;
}) {
  return <span className="skeleton" style={{ width, height }} aria-hidden="true" />;
}
