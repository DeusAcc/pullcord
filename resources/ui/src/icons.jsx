// Cause glyphs (24px grid, stroke icons drawn for Pullcord).
const P = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' };
const paths = {
  material: <><path d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5z" {...P} /><path d="M3 7.5 12 12l9-4.5M12 12v9" {...P} /></>,
  machine: <><circle cx="12" cy="12" r="3.2" {...P} /><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" {...P} /></>,
  quality: <><path d="M12 2.8 19.5 6v5.6c0 4.4-3.1 8.2-7.5 9.6-4.4-1.4-7.5-5.2-7.5-9.6V6z" {...P} /><path d="m8.6 12 2.4 2.4 4.6-4.8" {...P} /></>,
  safety: <><path d="M12 3.2 22 20.5H2z" {...P} /><path d="M12 9.5v5M12 17.6v.1" {...P} /></>,
  tooling: <path d="M14.5 4.5a4.5 4.5 0 0 0-1 4.8L4.4 18.4a1.9 1.9 0 0 0 2.7 2.7l9.1-9.1a4.5 4.5 0 0 0 5.6-5.8l-2.9 2.9-2.6-.4-.4-2.6 2.9-2.9a4.5 4.5 0 0 0-4.3 1.3z" {...P} />,
  other: <><circle cx="12" cy="12" r="9.2" {...P} /><path d="M9.4 9.3a2.7 2.7 0 1 1 3.6 2.6c-.6.3-1 .9-1 1.6v.6M12 17.2v.1" {...P} /></>,
  help: <><circle cx="9" cy="6" r="2.4" {...P} /><path d="M4.5 21v-6.5a4.5 4.5 0 0 1 9 0V21M13.5 13l3.5-4.5V3.5" {...P} /><path d="M17 3.5v0" {...P} /></>,
  it: <><rect x="3" y="4" width="18" height="12" rx="2" {...P} /><path d="M8 20h8M12 16v4M7 8.5v3M10 8.5v3M13 8.5v3M16.5 8.5v3" {...P} /></>,
  siren: <><path d="M6.5 19v-6a5.5 5.5 0 0 1 11 0v6" {...P} /><path d="M4 19.5h16M12 2.5v2M4.2 5.7l1.4 1.4M19.8 5.7l-1.4 1.4M12 10v5" {...P} /></>,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" {...P} />,
  plus: <path d="M12 5v14M5 12h14" {...P} />,
  bulb: <><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z" {...P} /></>,
  bell: <><path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z" {...P} /><path d="M10 20.5a2 2 0 0 0 4 0" {...P} /></>,
  assets: <><rect x="3" y="3" width="7.5" height="7.5" rx="1.5" {...P} /><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5" {...P} /><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5" {...P} /><path d="M17.25 14v6.5M14 17.25h6.5" {...P} /></>,
  sync: <><path d="M20 11a8 8 0 0 0-14.3-4.6L4 8.5M4 13a8 8 0 0 0 14.3 4.6L20 15.5" {...P} /><path d="M4 3.5v5h5M20 20.5v-5h-5" {...P} /></>,
  external: <><path d="M14 4h6v6M20 4l-9 9" {...P} /><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" {...P} /></>,
  walk: <><circle cx="13" cy="4.5" r="1.8" {...P} /><path d="m9 21 2.5-6.5L14 17v4M8 11l3-3.5 4 1 2 3.5M11.5 14.5l1-6" {...P} /></>,
};
export const Icon = ({ name, size = 24 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">{paths[name] || paths.other}</svg>
);
