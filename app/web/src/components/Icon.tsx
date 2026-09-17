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
  alert: "M12 3 2 20h20L12 3ZM12 9v5M12 17h.01",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v6M12 7h.01",
  shield: "M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3Z",
  fileX: "M7 3h7l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM14 3v4h4M10 13l4 4M14 13l-4 4",
  eyeOff:
    "M3 3l18 18M10.6 10.6a2.5 2.5 0 0 0 3.5 3.5M6.6 6.6C4.5 8 3 10 3 12c1.8 3.8 5.5 7 9 7 1.6 0 3.1-.5 4.5-1.3M9.9 4.2A10.6 10.6 0 0 1 12 4c3.5 0 7.2 3.2 9 7-.4.8-1 1.7-1.6 2.5",
  eye: "M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  unlock: "M7 11V7a5 5 0 0 1 9.6-2M7 11h11a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1Z",
  layers: "m12 3-9 5 9 5 9-5-9-5ZM3 13l9 5 9-5",
  zap: "M13 2 3 14h7l-1 8 10-12h-7l1-8Z",
  arrowRight: "M5 12h14M13 6l6 6-6 6",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3.5 3.5",
  route: "M6 19a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM18 10a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM8 17l3-6 3 3 3-6",
  database:
    "M12 5c4.4 0 8-1.1 8-2.5S16.4 0 12 0 4 1.1 4 2.5 7.6 5 12 5ZM4 2.5V19c0 1.4 3.6 2.5 8 2.5s8-1.1 8-2.5V2.5M4 8.5C4 9.9 7.6 11 12 11s8-1.1 8-2.5M4 14.5c0 1.4 3.6 2.5 8 2.5s8-1.1 8-2.5",
  logout: "M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3",
  copy: "M8 8h11a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1ZM5 16H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v1",
  download: "M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2",
  share:
    "M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM8.6 13.5l6.8 3.9M15.4 6.6 8.6 10.5",
  printer: "M6 9V3h12v6M6 18H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-1M7 15h10v6H7z",
  mail: "M3 6a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6ZM3.6 6.4 12 12.9l8.4-6.5",
  whatsapp:
    "M20.5 11.8a8.5 8.5 0 0 1-12.7 7.4L3.5 20.5l1.4-4.2A8.5 8.5 0 1 1 20.5 11.8ZM9.2 8.6c.3-.1.6 0 .8.3l.8 1.4c.1.3.1.6-.1.8l-.5.6c-.2.2-.2.4-.1.6a7 7 0 0 0 2.6 2.6c.2.1.5.1.6-.1l.6-.5c.2-.2.5-.2.8-.1l1.4.8c.3.2.4.5.3.8-.3 1-1.2 1.6-2.2 1.5a7.6 7.6 0 0 1-5.6-5.6c-.1-1 .5-1.9 1.4-2.2Z",
  link: "M10.5 13.5a5 5 0 0 0 7.1 0l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1M13.5 10.5a5 5 0 0 0-7.1 0l-2 2a5 5 0 0 0 7.1 7.1l1.1-1.1",
  file: "M7 3h7l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM14 3v4h4M9 13h6M9 17h4",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM21 21l-4.3-4.3",
  calendar: "M4 6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6ZM8 3v4M16 3v4M4 10h16",
  school: "M12 3 2 8l10 5 10-5-10-5ZM6 11v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5M20 8v6",
  filter: "M3 5h18l-7 8.2V20l-4 1.5v-8.3L3 5Z",
  sort: "M8 4v16m0 0-3.5-3.5M8 20l3.5-3.5M16 20V4m0 0-3.5 3.5M16 4l3.5 3.5",
  arrowDown: "M12 4v15m0 0-5.5-5.5M12 19l5.5-5.5",
  refresh: "M20.5 12a8.5 8.5 0 1 1-2.6-6.1M20.5 4.5V10H15",
  droplet: "M12 2C12 2 5 11 5 15.5A7 7 0 0 0 19 15.5C19 11 12 2 12 2Z",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3 12h18M12 3c2.5 2.5 4 5.6 4 9s-1.5 6.5-4 9c-2.5-2.5-4-5.6-4-9s1.5-6.5 4-9Z",
  // The real LinkedIn and X brand marks, as filled glyphs -- see
  // FILLED_ICONS below for why these two break this set's stroke style.
  // (`x` above remains the plain close-dialog cross; these are the brand
  // marks, hence `socialX`.)
  linkedin:
    "M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 0 1-2.063-2.065 2.064 2.064 0 1 1 2.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z",
  socialX:
    "M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z",
  // A simplified rendition of Solana's three-bar mark (not a pixel-exact
  // trace of the brand asset) -- used only at small sizes next to a
  // balance figure, where recognizability matters more than precision.
  solana:
    "M4.7 17.3a1 1 0 0 1 .7-.3h14.6a.5.5 0 0 1 .35.85l-3.2 3.2a1 1 0 0 1-.7.3H1.15a.5.5 0 0 1-.35-.85l3.2-3.2ZM4.7 3.3a1 1 0 0 1 .7-.3h14.6a.5.5 0 0 1 .35.85l-3.2 3.2a1 1 0 0 1-.7.3H1.15a.5.5 0 0 1-.35-.85l3.2-3.2ZM16.5 10.3a1 1 0 0 0-.7-.3H1.15a.5.5 0 0 0-.35.85l3.2 3.2a1 1 0 0 0 .7.3h14.6a.5.5 0 0 0 .35-.85l-3.2-3.2Z",
};

/**
 * Icons drawn as solid shapes rather than this set's default 2px stroke.
 * Only the third-party brand marks belong here: a logo is a specific
 * filled shape, and re-drawing it as an outline is what made `socialX`
 * read as a close/delete cross instead of the X logo. Everything else
 * stays stroked so the set remains visually consistent.
 */
const FILLED_ICONS = new Set<keyof typeof paths>(["linkedin", "socialX", "solana"]);

export default function Icon({ name, size = 18, className }: IconProps & { name: keyof typeof paths }) {
  const filled = FILLED_ICONS.has(name);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke={filled ? "none" : "currentColor"}
      strokeWidth={filled ? undefined : 2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
