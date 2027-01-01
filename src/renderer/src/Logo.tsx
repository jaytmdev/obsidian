import type { CSSProperties, ReactNode } from 'react'

/**
 * The stone in Obsidian's name. Each facet is the accent at a lightness of its own, its colour a little weaker or
 * turned a little, so that the stone shines the same in every accent: [lightness, times the saturation, degrees, path].
 */
const STONE: readonly (readonly [number, number, number, string])[] = [
  [20, 0.9, 0, 'M10 220.5L10 86.5L85 11.5L215 11.5L291 86.5L291 217L218.5 289.5L82 289.5ZM114 89L111 89.5L110 91.5L110 223L111 225L114 225L220 159L222 157L220 155Z'],
  [26, 1, 8, 'M291 86.5L291 217L218.5 289.5L82 289.5L14.7 225L110 175.4L110 223L111 225L114 225L220 159L222 157L220 155L187.7 134.9L287.4 82.9Z'],
  [33, 1, 5, 'M86.3 289.5L52.5 207L110 179.2L110 223L111 225L114 225L141.6 207.8L223.8 284.2L218.5 289.5Z'],
  [50, 1, 0, 'M201.4 143.4L247.5 102L286.4 81.9L291 86.5L291 217L222.6 285.4L123.7 219L220 159L222 157L220 155Z'],
  [69, 0.94, 15, 'M157.3 116L213.2 11.5L215 11.5L286.4 82L189.5 135.5L176.1 127.7Z'],
  [62, 0.97, 14, 'M110 181.2L15.2 225.4L15.1 225.3L110 165.8Z'],
  [42, 0.62, -2, 'M32.5 99.5L10 86.5L85 11.5L110 91.5Z'],
  [57, 0.75, -5, 'M32.5 99.5L10 86.5L85 11.5Z'],
  [73, 1, 0, 'M31.5 75L10 86.5L85 11.5Z'],
  [33, 0.78, -4, 'M110 91.5L85 11.5L215 11.5L113.1 89.2L111 89.5Z'],
  [29, 0.77, -4, 'M10 220.5L10 86.5L32.5 99.5Z'],
  [62, 1, -1, 'M260 110.5L291 86.5L291 217Z'],
  [68, 1, 2, 'M260 110.5L291 86.5L221 156L220.9 155.9Z'],
  [40, 0.83, -1, 'M218.5 289.5L220 159L221.1 157.9L291 217Z'],
  [57, 1, 1, 'M254 240L220.6 158.4L221.1 157.9L291 217Z'],
  [29, 0.79, -4, 'M218.5 289.5L82 289.5L116 223.8L123.8 218.9Z'],
  [59, 1, 1, 'M82 289.5L10 220.5L52.5 205Z'],
  [83, 1, 20, 'M232.5 43L215 11.5L288.9 84.4Z'],
  [81, 1, 18, 'M157.3 116L215 11.5L203.5 48L157.3 116Z']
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
