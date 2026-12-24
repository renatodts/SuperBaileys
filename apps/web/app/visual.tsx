const paths = {
  chat: 'M6 18 3 21l.9-5A9 9 0 1 1 6 18ZM8 10h8m-8 4h5',
  phone: 'M8 2h8q2 0 2 2v16q0 2-2 2H8q-2 0-2-2V4q0-2 2-2ZM10 5h4m-3 14h2',
  team: 'M2 20v-1a6 5 0 0 1 12 0v1M8 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8ZM16 4a3.5 3.5 0 0 1 0 7m1 3q5 1 5 6',
  admin: 'M12 2 3 6v5q0 7 9 11 9-4 9-11V6ZM8.5 12l2.5 2.5 5-5',
  settings:
    'M4 7h9m5 0h2M4 17h2m5 0h9M15.5 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM8.5 19.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  user: 'M4 21v-1a8 6 0 0 1 16 0v1M12 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8Z',
  brand:
    'M12 3a9 9 0 1 0 0 18q2 0 2-1.7 0-1-.6-1.7-.5-.6-.5-1.3 0-1.5 1.7-1.5H17q4 0 4-4 0-7.8-9-7.8ZM7.5 12h.01M9.5 7.5h.01M14.5 7.5h.01',
  workspace: 'M4 21V5l9-3v19M13 8h7v13M2 21h20M7.5 8h2M7.5 12h2M7.5 16h2M16 12h1.5M16 16h1.5',
  next: 'm9 6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  logout: 'M10 3H5q-2 0-2 2v14q0 2 2 2h5m6-14 5 5-5 5M9 12h12',
  updown: 'm8 9.5 4-4 4 4m0 5-4 4-4-4',
  out: 'M14 4h6v6m0-6-9 9M18 14v5q0 1-1 1H5q-1 0-1-1V7q0-1 1-1h5',
  monitor: 'M4 4h16q1 0 1 1v11q0 1-1 1H4q-1 0-1-1V5q0-1 1-1ZM12 17v4m-4 0h8',
  sun: 'M12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9ZM12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4m0-14.2-1.4 1.4M6.3 17.7l-1.4 1.4',
  moon: 'M20.5 14.5A9 9 0 1 1 9.5 3.5a7 7 0 0 0 11 11Z',
  back: 'm14 5-7 7 7 7',
  attach: 'm9 12 6-6a2.1 2.1 0 0 1 3 3L9 18a4.25 4.25 0 0 1-6-6l9-9a6.36 6.36 0 0 1 9 9L11 22',
  mic: 'M9 5a3 3 0 1 1 6 0v7a3 3 0 1 1-6 0ZM5 11v1a7 7 0 0 0 14 0v-1m-7 8v3',
  send: 'm3 3 19 9-19 9 3-9ZM6 12h15',
  reply: 'm9 5-7 7 7 7v-4q9-1 13 4-1-10-13-10Z',
  keyboard:
    'M3 6h18q1 0 1 1v10q0 1-1 1H3q-1 0-1-1V7q0-1 1-1ZM6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10',
  box: 'M3 13 6 4h12l3 9v7H3ZM3 13h5l2 3h4l2-3h5',
  plus: 'M5 12h14M12 5v14',
  note: 'M4 3h16v12l-6 6H4ZM14 21v-6h6M8 8h8m-8 4h4',
  lock: 'M5 10h14v11H5ZM8 10V7a4 4 0 0 1 8 0v3m-4 5v2',
  tick: 'm5 12 5 5L20 7',
  file: 'M5 2h9l5 5v15H5ZM14 2v6h5M9 13h6m-6 4h4',
  contacts:
    'M4 3h14q2 0 2 2v14q0 2-2 2H4ZM8 3v18M14 11a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm-4 5q1-3 4-3t4 3',
  tag: 'M3 3h8l10 10-8 8L3 11ZM7.5 7.5h.01',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6m4-6v6',
  close: 'M6 6l12 12M18 6 6 18',
  menu: 'M4 7h16M4 12h16M4 17h16',
  filter: 'M4 6h16M7 12h10M10 18h4',
  sales: 'M3 4h18l-7 8.5V18l-4 2.5v-8Z',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  forward: 'M14 5l7 7-7 7M21 12h-9q-8 0-9 8',
  forwardMany: 'M10 5l7 7-7 7M15 5l7 7-7 7M17 12h-6q-7 0-8 8',
  variable:
    'M8 4q-3 0-3 3v2q0 3-2 3 2 0 2 3v2q0 3 3 3M16 4q3 0 3 3v2q0 3 2 3-2 0-2 3v2q0 3-3 3M10 9l4 6M14 9l-4 6',
  bolt: 'M13 2 5 14h6l-1 8 8-12h-6Z',
  poll: 'M5 20V10M12 20V4M19 20v-7',
  spark: 'M12 3q1 8 9 9-8 1-9 9-1-8-9-9 8-1 9-9Z',
  question:
    'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18ZM9.3 9.5a2.7 2.7 0 1 1 3.9 2.4q-1.2.6-1.2 1.9M12 17h.01',
  list: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
  branch: 'M4 12h5q3 0 4-3t4-3h3m-3-3 3 3-3 3M9 12q3 0 4 3t4 3h3m-3-3 3 3-3 3',
  globe: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18ZM3 12h18M12 3q4 4 4 9t-4 9q-4-4-4-9t4-9Z',
  flag: 'M5 21V4h12l-2 4 2 4H5',
  cursor: 'm5 3 14 8-6 2-3 6Z',
  hand: 'M7 12V6.5a1.5 1.5 0 0 1 3 0V11m0-1V4.5a1.5 1.5 0 0 1 3 0V11m0-5a1.5 1.5 0 0 1 3 0v5m0-2.5a1.5 1.5 0 0 1 3 0V14q0 7-6 7-4 0-6-3l-3-4.5A1.5 1.5 0 0 1 6 12l1 1.5',
  minus: 'M5 12h14',
  alert: 'M12 4 2.5 20h19ZM12 10v4.5M12 17.3h.01',
  undo: 'M8 5 4 9l4 4M4 9h10a5 5 0 0 1 0 10H9',
  redo: 'm16 5 4 4-4 4M20 9H10a5 5 0 0 0 0 10h5',
  tidy: 'M4 4h6v6H4ZM14 4h6v6h-6ZM4 14h6v6H4ZM14 17h6',
  map: 'M3 5h18v14H3ZM12 11h6v5h-6Z',
  fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  edit: 'M4 20l1-5L16 4l4 4L9 19ZM13.5 6.5l4 4',
  clock: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18ZM12 7v5l3 2',
  copy: 'M9 9h11v11H9ZM5 15H4V4h11v1',
  play: 'M7 4v16l13-8Z',
  search: 'M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14Zm5-2 5 5',
  bot: 'M5 8h14q2 0 2 2v8q0 2-2 2H5q-2 0-2-2v-8q0-2 2-2ZM12 8V4m-1 0h2M9 13h.01M15 13h.01M9 17h6',
};

export type IconName = keyof typeof paths;

export function Icon({ name, size = 19 }: { name: IconName; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

export function Avatar({ name }: { name: string }) {
  // whole characters, and no initial of a word that is only an emoji
  const words = name
    .trim()
    .split(/\s+/)
    .filter((w, i) => i === 0 || /^[\p{L}\p{N}]/u.test(w));
  const first = [...(words[0] ?? '')];
  const initials =
    words.length > 1
      ? (first[0] ?? '') + String.fromCodePoint(words.at(-1)?.codePointAt(0) ?? 32)
      : first.slice(0, 2).join('');
  return (
    <span className="avatar" aria-hidden="true">
      {name.startsWith('+') ? <Icon name="phone" /> : initials.toUpperCase()}
    </span>
  );
}

export function QuietScene() {
  return (
    <div className="scene" aria-hidden="true">
      <svg aria-hidden="true" viewBox="0 0 900 360" preserveAspectRatio="none">
        {Array.from({ length: 32 }, (_, i) => {
          const d = `M-30 ${90 + i * 6} C240 ${60 + i * 11} 360 ${490 - i * 9} 620 ${215 + i * 3} S880 ${30 + i * 6} 960 ${70 + i * 9}`;
          return <path key={d} d={d} />;
        })}
      </svg>
      <div className="glass-chat">
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}
