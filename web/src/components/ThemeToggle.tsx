import { toggleTheme, useTheme } from "../theme";

const STAR = "M0-3.4.8-.8 3.4 0 .8.8 0 3.4-.8.8-3.4 0-.8-.8Z";

/** Heads is day, tails is night. */
export function ThemeToggle({ className = "" }: { className?: string }) {
  const dark = useTheme() === "dark";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label="Dark mode"
      title={dark ? "Switch to light" : "Switch to dark"}
      className={`theme-toggle ${className}`}
      onClick={(event) => toggleTheme(event.currentTarget)}
    >
      <svg viewBox="0 0 78 42" aria-hidden>
        <g className="tt-stars">
          <path d={STAR} transform="translate(14 13)" />
          <path d={STAR} transform="translate(30 9) scale(.7)" />
          <path d={STAR} transform="translate(25 22) scale(.55)" />
          <path d={STAR} transform="translate(40 17) scale(.6)" />
        </g>
        <g className="tt-hill">
          <path d="M-2 33C10 25 20 27 32 32s26 3 48-7v20H-2Z" />
          <path d="M-2 38c14-6 24-5 36-1s26 2 46-6M10 28.500 4 44M24 29.500 21 44M39 34v10M54 33.500 58 44M68 30l6 14" fill="none" />
        </g>
      </svg>
      <span className="tt-coin" aria-hidden>
        <svg className="heads" viewBox="0 0 32 32">
          <circle cx="16" cy="16" r="15" fill="#e2a400" stroke="#0b1230" strokeWidth="2" />
          <circle cx="16" cy="16" r="11" fill="#ffc93d" />
          <path d="M20 12.200c-.7-1.500-2.200-2.200-4-2.200-2.200 0-3.900 1.100-3.900 2.900 0 4.200 8 1.900 8 6.200 0 1.900-1.800 3-4.100 3-2 0-3.700-.8-4.300-2.500M16 8v16" fill="none" stroke="#0b1230" strokeWidth="2.100" strokeLinecap="round" />
        </svg>
        <svg className="tails" viewBox="0 0 32 32">
          <circle cx="16" cy="16" r="15" fill="#a9b8dd" stroke="#0b1230" strokeWidth="2" />
          <circle cx="16" cy="16" r="11.500" fill="#eaf0ff" />
          <g fill="#b9c7e8">
            <circle cx="12" cy="12.500" r="3.200" />
            <circle cx="20.500" cy="17.500" r="2.400" />
            <circle cx="13.500" cy="21" r="1.700" />
            <circle cx="19.500" cy="10" r="1.200" />
          </g>
        </svg>
      </span>
    </button>
  );
}
