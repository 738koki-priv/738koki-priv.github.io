import type { ItemType } from "../core/vault/schema";

const PATHS = {
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4",
  plus: "M12 5v14M5 12h14",
  star: "M12 4l2.5 5.1 5.6.8-4 4 .9 5.6-5-2.7-5 2.7.9-5.6-4-4 5.6-.8z",
  copy: "M9 9h10v11H9zM5 15V4h10",
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 14.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6z",
  eyeOff:
    "M4 4l16 16M9.5 5.9A9 9 0 0 1 12 5.5c6 0 9.500 6.500 9.500 6.500a17 17 0 0 1-3 3.700M6.300 7.700A16 16 0 0 0 2.500 12S6 18.500 12 18.500a9 9 0 0 0 4-.900",
  open: "M14 5h5v5M19 5l-8 8M17 14v5H5V7h5",
  lock: "M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 0 1 7 0v3",
  sliders:
    "M4 8h9M17 8h3M4 16h3M11 16h9M15 10.300a2.300 2.300 0 1 0 0-4.600 2.300 2.300 0 0 0 0 4.600zM9 18.300a2.300 2.300 0 1 0 0-4.600 2.300 2.300 0 0 0 0 4.600z",
  back: "M15 5l-7 7 7 7",
  edit: "M5 19l1-4L16 5l3 3L9 18z",
  trash: "M5 7h14M10 7V4.500h4V7M7 7l1 13h8l1-13",
  duplicate: "M9 9h10v11H9zM5 15V4h10M14 12v5M11.500 14.500h5",
  check: "M5 12.500l4.500 4.500L19 7.500",
  alert: "M12 4l9 16H3zM12 10v4.500M12 17.200v.1",
  device: "M7 3h10v18H7zM11 18h2",
  cloud: "M7.500 18.500a4 4 0 0 1-.500-8 5.500 5.500 0 0 1 10.500 1 3.600 3.600 0 0 1-.500 7z",
  cloudOff:
    "M4 4l16 16M7 10.500a4 4 0 0 0 .500 8H17M9.500 7.200a5.500 5.500 0 0 1 8 4.300 3.600 3.600 0 0 1 2.200 5.500",
  generate:
    "M4 12a8 8 0 0 1 14-5.300M18 3v4h-4M20 12a8 8 0 0 1-14 5.300M6 21v-4h4M12 9.500v5M9.800 10.800l4.400 2.400M14.200 10.800l-4.400 2.400",
  refresh: "M4 12a8 8 0 0 1 14-5.300M18 3v4h-4M20 12a8 8 0 0 1-14 5.300M6 21v-4h4",
  history: "M4.500 12a7.500 7.500 0 1 0 2.500-5.600M7 3v4h4M12 8v4.500l3 1.800",
  upload: "M12 16V5M7.500 9L12 4.500 16.500 9M5 20h14",
  list: "M4 7h16M4 12h16M4 17h16",
  close: "M6 6l12 12M18 6L6 18",
  download: "M12 4v11M7.500 11l4.500 4.500 4.500-4.500M5 20h14",
  login:
    "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c5 5.500 5 12.500 0 18M12 3c-5 5.500-5 12.500 0 18",
  card: "M3 6h18v12H3zM3 10h18M6 15h4",
  bank: "M4 9.500L12 4l8 5.500zM6 10v7M10 10v7M14 10v7M18 10v7M4 20h16",
  server: "M4 5h16v6H4zM4 13h16v6H4zM7.500 8v.1M7.500 16v.1",
  apikey: "M8 16.500a4.500 4.500 0 1 0 0-9 4.500 4.500 0 0 0 0 9zM12.500 12H21v3.500M17 12v3",
  wifi: "M3 9.500c5-4.600 13-4.600 18 0M6 13c3.500-3.100 8.500-3.100 12 0M9 16.300c1.800-1.500 4.200-1.500 6 0M12 19.300v.1",
  identity:
    "M3 5h18v14H3zM8.500 12.500a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM5.500 16c.6-1.600 5.400-1.600 6 0M14.500 10H18M14.500 14H18",
  note: "M6 3.500h8.500L19 8v12.500H6zM14 4v4.500h4.500M9 12.500h7M9 16h5",
} satisfies Record<string, string> & Record<ItemType, string>;

export type IconName = keyof typeof PATHS;

export function Icon({
  name,
  size = 20,
  filled = false,
}: {
  name: IconName;
  size?: number;
  filled?: boolean;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/** ロック画面の印。鍵穴そのもの。 */
export function Keyhole({ size = 96 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" aria-hidden="true" focusable="false">
      <circle cx="48" cy="48" r="46" fill="currentColor" />
      <path d="M48 24a15 15 0 0 0-8 27.700L34.500 74h27L56 51.700A15 15 0 0 0 48 24z" fill="var(--door)" />
    </svg>
  );
}
