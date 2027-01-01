import { memo, type ReactNode } from 'react'

/**
 * The light behind every page: the faces of a piece of obsidian, lit in the theme's own colours. It is drawn once
 * and never moves, and the pages scroll over it. Where and how strongly it shows is in kit.css.
 */
export const Atmosphere = memo(function Atmosphere(): ReactNode {
  return (
    <div className="atmosphere" aria-hidden="true">
      <svg viewBox="0 0 1200 560" preserveAspectRatio="xMaxYMin slice">
        <defs>
          <linearGradient id="face-a" x1="1" y1="0" x2="0" y2="1"><stop className="glow-2" /><stop offset="1" className="glow-1" stopOpacity="0" /></linearGradient>
          <linearGradient id="face-b" x1="0" y1="0" x2=".6" y2="1"><stop className="glow-1" /><stop offset="1" className="glow-2" stopOpacity=".1" /></linearGradient>
          <linearGradient id="face-c" x1="0" y1="0" x2="1" y2="1"><stop className="glow-2" stopOpacity=".9" /><stop offset="1" className="glow-1" stopOpacity=".15" /></linearGradient>
          <linearGradient id="shine" x2="0" y2="1"><stop stopColor="#fff" stopOpacity=".7" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient>
        </defs>
        <g className="faces">
          <path fill="url(#face-a)" opacity=".34" d="M560 0H1200V330L905 262Z" />
          <path fill="url(#face-b)" opacity=".5" d="M742 0H918L1012 402L905 262Z" />
          <path fill="url(#face-c)" opacity=".62" d="M918 0H1120L1200 96V180L1012 402Z" />
          <path fill="url(#face-b)" opacity=".3" d="M1012 402L1200 180V520Z" />
          <path fill="url(#face-a)" opacity=".22" d="M300 0H560L905 262L640 196Z" />
          <path fill="url(#face-b)" opacity=".2" d="M640 196L905 262L1012 402L770 372Z" />
          <path fill="url(#shine)" opacity=".5" d="M918 0H931L1014 390L1012 402Z" />
          <path fill="url(#shine)" opacity=".22" d="M560 0H572L905 262Z" />
        </g>
        <path className="edges" d="M560 0L905 262L1012 402L918 0M742 0L905 262L640 196L300 0M1012 402L1200 180M1012 402L1200 520M640 196L770 372L1012 402M1120 0L1200 96" />
      </svg>
    </div>
  )
})
