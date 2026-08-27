import CopyButton from "./CopyButton";

/** e.g. "DNTHqCY...vXNsH" -- long pubkeys/hashes are meaningless to read in full, only to compare/paste. */
function truncateMiddle(value: string, head: number, tail: number): string {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}...${value.slice(-tail)}`;
}

export default function CopyableMono({
  value,
  truncate = true,
  head = 8,
  tail = 6,
}: {
  value: string;
  truncate?: boolean;
  head?: number;
  tail?: number;
}) {
  return (
    <span className="copyable-mono">
      <span className="mono" title={truncate ? value : undefined}>
        {truncate ? truncateMiddle(value, head, tail) : value}
      </span>
      <CopyButton text={value} />
    </span>
  );
}
