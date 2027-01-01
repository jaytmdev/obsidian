import type { CSSProperties, ReactNode } from 'react'

/**
 * The stone in Obsidian's name. Each facet is the accent at a lightness of its own, its colour a little weaker or
 * turned a little, so that the stone shines the same in every accent: [lightness, times the saturation, degrees, path].
 */
const STONE: readonly (readonly [number, number, number, string])[] = [
  [34, 1, 0, 'M84 10H216L290 84V216L216 290H84L10 216V84ZM105 78V222L230 150Z'],
  [74, 0.95, 14, 'M84 10H216L105 78L10 84Z'],
  [92, 0.8, 20, 'M84 10H216L125 21L10 84Z'],
  [54, 1, 1, 'M105 78L216 10L290 84L230 150Z'],
  [82, 0.9, 12, 'M216 10L290 84L230 150L248 77Z'],
  [47, 1, -5, 'M230 150L290 84V216L216 290Z'],
  [68, 1, 6, 'M290 84V216L216 290L264 207Z'],
  [23, 0.88, -8, 'M105 222L230 150L216 290L84 290Z'],
  [49, 1, 0, 'M105 222L216 290H84L10 216Z'],
  [64, 1, 10, 'M10 84L105 78L10 216Z'],
  [40, 1, -3, 'M10 216L105 78V222Z'],
  [89, 0.8, 16, 'M10 84L105 78L100 86Z'],
  [77, 0.9, 18, 'M105 222L230 150L194 181Z']
]

const WORD = 'M35 0H117L151 33V100L116 134H35L0 100V33Z M50 30L35 45V87L50 102H101L116 87V45L101 30Z M196 0H306L332 24V51L319 64L334 78V107L306 134H196Z M230 29V51H291L298 44V36L291 29Z M230 80V102H292L300 95V87L292 80Z M506 0V29H416L408 36V44L416 51H485L510 74V110L483 134H376V102H469L477 95V87L469 80H401L376 57V24L402 0Z M554 0H588V134H554Z M634 0H733L767 32V101L731 134H634Z M668 30V102H717L732 88V44L718 30Z M809 0H843V134H809Z M876 134L944 0H975L1040 134H1003L991 109H925L913 134Z M939 79H977L958 39Z M1072 134V0H1103L1173 80V0H1207V134H1178L1106 55V134Z'

const facet = (light: number, colour: number, turn: number): CSSProperties =>
  ({ fill: `hsl(from var(--logo-ink) calc(h + ${turn}) calc(s * ${colour}) ${light}%)` })

/** The name as it stands in the side bar. */
export function Logo({ label }: { label: string }): ReactNode {
  return (
    <svg className="brand" viewBox="0 0 1550 300" role="img" aria-label={label}>
      {STONE.map(([light, colour, turn, path]) => <path key={path} className="stone" style={facet(light, colour, turn)} d={path} />)}
      <path className="word" fillRule="evenodd" transform="translate(331 83)" d={WORD} />
    </svg>
  )
}
