import { useId, type CSSProperties, type ReactNode } from 'react'
import type { ThemeChoiceId } from '../../shared/types'

// Small, decorative landscape swatches. Each uses the actual palette of its button.
const scenes: Record<ThemeChoiceId, [string, string, number, number, string]> = {
  obsidian: ['#9552fc', '#342273', 128, 30, 'crystal'],
  midnight: ['#517ed4', '#15234f', 47, 22, 'peaks'],
  ember: ['#ff863c', '#8b2434', 114, 38, 'dunes'],
  evergreen: ['#67dab1', '#175947', 79, 26, 'forest'],
  neon: ['#ff58c7', '#491d9d', 90, 34, 'city'],
  blackout: ['#725796', '#020207', 97, 31, 'eclipse'],
  aurora: ['#56edca', '#343790', 134, 20, 'lights'],
  rosewood: ['#f4a2ab', '#8d3956', 48, 33, 'grove'],
  graphite: ['#aeb6be', '#474d56', 121, 24, 'towers'],
  daylight: ['#efa7c0', '#a48cec', 109, 29, 'hills'],
  frost: ['#b6e5fc', '#6496d5', 74, 23, 'peaks'],
  parchment: ['#f2bf77', '#c58255', 63, 37, 'mesa'],
  // Its colours are only known while it is drawn, and so is whether it is a light theme.
  custom: ['light-dark(color-mix(in srgb, var(--accent) 45%, var(--bg)), var(--accent))', 'color-mix(in srgb, var(--accent) 35%, var(--bg))', 92, 28, 'peaks']
}

/** `style` has the colours of a custom theme that isn't in use. Without it the page's own count. */
export function ThemeArt({ theme, style }: { theme: ThemeChoiceId; style?: CSSProperties }): ReactNode {
  const id = useId()
  const [horizon, sky, x, position, scene] = scenes[theme]
  const y = Math.max(position, 26)
  const light = ['daylight', 'frost', 'parchment'].includes(theme)
  const custom = theme === 'custom'
  const ink = custom ? 'light-dark(var(--accent), var(--side))' : light ? 'var(--accent)' : 'var(--side)'
  const dunes = scene === 'dunes' || scene === 'hills' || scene === 'mesa'
  return (
    <svg className="theme-art" data-theme={theme} style={style} viewBox="0 0 180 80" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor={custom ? `light-dark(${sky}, var(--side))` : light ? sky : 'var(--side)'} />
          <stop offset=".72" stopColor={horizon} />
          <stop offset="1" stopColor={sky} />
        </linearGradient>
        <radialGradient id={id + 'sun'}>
          <stop stopColor="#fff" stopOpacity=".44" /><stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="180" height="80" fill={`url(#${id})`} />
      {scene === 'lights' && <path d="M-5 0 Q48 62 86 18 T185 7 M-5 -12 Q48 53 86 10 T185 -2" fill="none" stroke="#71ffd3" strokeWidth="6" opacity=".36" />}
      {!light && Array.from({ length: 25 }, (_, i) =>
        <circle key={i} cx={(i * 53 + 17) % 180} cy={(i * i * 3 + i) % 40} r={i % 4 ? .42 : .85} fill={custom ? 'light-dark(transparent, white)' : 'white'} opacity=".7" />)}
      <circle cx={x} cy={y} r="37" fill={`url(#${id}sun)`} />
      <circle cx={x} cy={y} r={dunes || scene === 'city' ? 18 : 11} fill={scene === 'city' ? '#ffdb9d' : '#fff9e9'} />
      {scene === 'eclipse' && <circle cx={x} cy={y} r="10" fill="black" />}
      {theme === 'midnight' && <circle cx={x + 4} cy={y - 3} r="10" fill={sky} />}
      <path fill={ink} opacity=".42" d={dunes ? 'M0 45 Q30 30 76 48 T180 34 V80 H0Z' : 'M0 55L26 35L44 49L68 29L83 42L92 39L114 51L146 33L180 54V80H0Z'} />
      <path fill={ink} opacity=".68" d={dunes ? 'M0 59 Q40 68 91 48 Q121 35 180 60V80H0Z' : 'M0 36L12 40L28 57L46 49L70 62L112 51L121 54L165 32L180 38V80H0Z'} />
      {scene === 'mesa' && <path fill={ink} opacity=".83" d="M90 60L108 45L112 26H131L136 42L144 46L149 36H159L165 49L180 58V80H90Z" />}
      {scene === 'towers' && <g fill={ink}>
        <path d="M15 67V42H21V31H25V42H30V67M41 68V35L52 26V68M55 69V17L61 11L72 21V69M74 69V38H86V69M90 69V45H98V69M132 77V37L146 31V77" />
        <path d="M61 12V67M67 24V56M48 35V65M142 39V57" stroke={horizon} opacity=".45" />
      </g>}
      {scene === 'grove' && <g fill={ink}>
        <path d="M135 70Q138 43 106 37L126 40L116 28L133 41L145 17L140 40L165 28Q138 46 144 70Z" />
        {Array.from({ length: 27 }, (_, i) =>
          <circle key={i} cx={135 + Math.sin(i * 7) * (22 + i % 15)} cy={23 + Math.cos(i * 7) * 10 + i % 5}
            r={6 + i % 5} fill={i % 3 ? '#813551' : '#ba5572'} />)}
        <path d="M20 56Q38 65 77 56L99 59L78 66L18 64Z" opacity=".7" />
      </g>}
      {scene === 'city' && Array.from({ length: 17 }, (_, i) => {
        const height = 13 + (i * 17 % 31)
        return <g key={i} transform={`translate(${i * 11} ${78 - height})`}>
          <rect width="10" height={height} fill={ink} />
          <path d="M2 4h5M2 7h3M2 10h5" stroke={horizon} opacity=".75" />
          {i % 3 === 0 && <path d="M5 0V-9" stroke={ink} />}
        </g>
      })}
      {scene === 'forest' && Array.from({ length: 27 }, (_, i) =>
        <path key={i} transform={`translate(${i * 7} ${62 + 8 * Math.sin(i / 6)}) scale(${.4 + (i * 13 % 17) / 22})`}
          d="M0 -34L-6 -17H-3L-9 -6H-5L-11 3H11L5 -6H9L3 -17H6Z" fill={ink} />)}
      {scene === 'crystal' && <g fill={ink}>
        <path d="M15 74L42 22L59 5L71 40L92 24L75 78Z" />
        <path d="M42 22L59 5L48 54L15 74ZM71 40L92 24L61 66Z" fill="#7043a5" />
        <path d="M48 54L59 5L63 32Z" fill="#bc95ff" opacity=".54" />
      </g>}
      <path fill={ink} d={dunes ? 'M0 51Q55 46 100 63T180 56V80H0Z' : 'M0 61L31 57L71 71L107 65L127 69L180 52V80H0Z'} />
    </svg>
  )
}
