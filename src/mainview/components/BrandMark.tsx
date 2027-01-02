/** The app icon's small drawing (assets/icons/icon-small.svg), for the app bar. */
export function BrandMark() {
  return (
    <svg width="24" height="24" aria-hidden viewBox="2 2 28 28">
      <defs>
        <linearGradient id="brand-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: "var(--brand-sky-top)" }} />
          <stop offset="1" style={{ stopColor: "var(--brand-sky-bottom)" }} />
        </linearGradient>
        <linearGradient id="brand-water" gradientUnits="userSpaceOnUse" x1="2" y1="11.98" x2="2" y2="30">
          <stop offset="0" style={{ stopColor: "var(--brand-water-top)" }} stopOpacity="0.9" />
          <stop offset="1" style={{ stopColor: "var(--brand-water-bottom)" }} stopOpacity="0.55" />
        </linearGradient>
        <clipPath id="brand-tile">
          <rect x="2" y="2" width="28" height="28" rx="6.3" />
        </clipPath>
      </defs>
      <rect x="2" y="2" width="28" height="28" rx="6.3" fill="url(#brand-sky)" />
      <path clipPath="url(#brand-tile)" fill="url(#brand-water)"
        d="M-1.36 17C-0.74 16.73 -0.14 16.41 0.39 15.99C0.92 15.57 1.38 15.08 1.78 14.54C2.19 13.99 2.5 13.39 2.83 12.81C3.17 12.22 3.56 11.66 4.05 11.2C4.54 10.74 5.13 10.38 5.78 10.18C6.42 9.98 7.12 9.95 7.78 10.1C8.43 10.25 9.05 10.58 9.56 11.01C10.08 11.44 10.5 11.98 10.84 12.57C11.18 13.15 11.44 13.78 11.75 14.38C12.05 14.98 12.41 15.55 12.84 16.08C13.26 16.6 13.76 17.07 14.31 17.46C14.86 17.84 15.47 18.15 16.11 18.35C16.76 18.54 17.44 18.63 18.11 18.6C18.79 18.57 19.45 18.43 20.12 18.33C20.78 18.22 21.45 18.14 22.12 18.09C22.8 18.03 23.47 18 24.15 18C24.82 18 25.5 18 26.17 18C26.84 18 27.52 18 28.19 18C28.87 18 29.54 18 30.22 18C30.89 18 31.57 18 32.24 18V33H-1.36Z" />
      <rect x="2.25" y="2.25" width="27.5" height="27.5" rx="6.05" fill="none" style={{ stroke: "var(--brand-rim)" }} strokeOpacity="0.4" strokeWidth="0.5" />
    </svg>
  );
}
