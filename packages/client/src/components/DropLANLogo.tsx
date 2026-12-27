/**
 * DropLANLogo — SVG logo matching the app icon (water drop + Wi-Fi arcs on purple squircle)
 * Used in the titlebar to keep visual identity consistent with the .app icon.
 */
import type { JSX } from 'react';

export function DropLANLogo({ size = 22 }: { size?: number }): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="100 100 824 824"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="droplan-logo-grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#8f7dff" />
          <stop offset="100%" stopColor="#5b45d6" />
        </linearGradient>
      </defs>
      <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#droplan-logo-grad)" />
      <svg x="100" y="100" width="824" height="824" viewBox="12 13 84 84">
        <path
          d="M54,26 C54,26 67,41 67,50 A13,13 0 1,1 41,50 C41,41 54,26 54,26 Z"
          fill="#ffffff"
        />
        <path
          d="M37,67 Q54,80 71,67"
          fill="none"
          stroke="#ffffff"
          strokeWidth="5"
          strokeLinecap="round"
        />
        <path
          d="M31,75 Q54,93 77,75"
          fill="none"
          stroke="#ffffff"
          strokeOpacity="0.6"
          strokeWidth="5"
          strokeLinecap="round"
        />
      </svg>
    </svg>
  );
}
