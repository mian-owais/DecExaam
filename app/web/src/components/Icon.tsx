type IconProps = { size?: number; className?: string };

/** Minimal hand-rolled stroke icon set -- avoids pulling in an icon package for ~12 glyphs. */
const paths: Record<string, string> = {
  home: "M4 11.5 12 4l8 7.5M6 10v9a1 1 0 0 0 1 1h3v-6h4v6h3a1 1 0 0 0 1-1v-9",
  plus: "M12 5v14M5 12h14",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  users: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16.5 8.5a2.5 2.5 0 1 0 0-5M18 20c0-2.6-1.7-4.8-4-5.6",
  edit: "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z",
  bar: "M5 21V10M12 21V4M19 21v-7",
  award: "M12 15a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11ZM8.2 13.5 7 21l5-2.5L17 21l-1.2-7.5",
  menu: "M4 7h16M4 12h16M4 17h16",
  x: "M6 6l12 12M18 6 6 18",
  activity: "M3 12h4l3 8 4-16 3 8h4",
  check: "M5 12.5 10 17l9-10",
  chevron: "m9 6 6 6-6 6",
  wallet: "M3 7a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v1H5a2 2 0 0 0 0 4v6a2 2 0 0 0 2 2h12a1 1 0 0 0 1-1v-3M16 12h.01",
};

export default function Icon({ name, size = 18, className }: IconProps & { name: keyof typeof paths }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
