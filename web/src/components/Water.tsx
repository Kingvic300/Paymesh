/** Money as water: how full the box is says how much is left. Sits behind the content of a positioned parent. */
export function Water({ level }: { level: number }) {
  const height = level <= 0 ? 0 : 7 + Math.min(1, level) * 93;
  return (
    <span className={height ? "water" : "water none"} style={{ height: `${height}%` }} aria-hidden>
      <svg viewBox="0 0 800 20" preserveAspectRatio="none">
        <path d="M0 10Q50 0 100 10T200 10T300 10T400 10T500 10T600 10T700 10T800 10V20H0Z" />
      </svg>
    </span>
  );
}
