/** The colours of the theme the user makes, and the code to share them with. */
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  COLOUR_KEYS, deriveTheme, FIRST_COLOURS, fromHsl, isHex, readThemeCode, sameColours, themeCode, toHsl, type ColourKey, type CustomColours, type Hsl
} from '../../shared/custom-theme'
import type { Settings } from '../../shared/types'
import { applyAppearance, coloursOf } from './appearance'
import { copy } from './ErrorBoundary'
import { t } from './i18n'
import { whenStill } from './still'
import { useNotice } from './ui'

/** The custom theme's own colours, for the picture of it between the other themes. */
export const CustomColoursContext = createContext<CustomColours>(FIRST_COLOURS)
export const useCustomColours = (): CustomColours => useContext(CustomColoursContext)

export function CustomTheme({ settings, set }: { settings: Settings; set: (patch: Partial<Settings>) => void }): ReactNode {
  const saved = coloursOf(settings)
  // Kept here until it is saved, as each save writes the data file and sends the whole library: too much for every step of a drag.
  const [draft, setDraft] = useState<CustomColours | null>(null)
  const colours = draft ?? saved
  const latest = useRef(set)
  useEffect(() => {
    latest.current = set
  })
  // The accent shown here is the one in use, so it is the theme's own from now on.
  const [still] = useState(() => whenStill((customTheme: CustomColours) => latest.current({ customTheme, accent: 'auto' })))
  useEffect(() => still.flush, [still]) // Also when the page is left right after a change.
  useEffect(() => {
    if (draft && sameColours(draft, saved)) setDraft(null)
  }, [draft, saved])
  // The whole window follows at once.
  useLayoutEffect(() => {
    if (draft) applyAppearance(document.documentElement, { ...settings, accent: 'auto', customTheme: draft })
  }, [draft, settings])

  const [sliders, setSliders] = useState<{ open: boolean; key: ColourKey }>({ open: false, key: 'background' })
  const change = (key: ColourKey, hex: string): void => {
    const next = { ...colours, [key]: hex.toLowerCase() }
    setDraft(next)
    still.set(next)
  }
  const use = (next: CustomColours): void => {
    setDraft(next)
    still.set(next)
    still.flush()
  }
  const { changed, glow } = deriveTheme(colours)
  return (
    <section className="custom-theme" aria-label={t('custom.title')} onBlur={still.flush}>
      <strong>{t('custom.title')}</strong>
      <p className="hint">{t('custom.hint')}</p>
      <div className="custom-colours">
        {COLOUR_KEYS.map((key) => (
          <div key={key} className="custom-colour">
            <input
              type="color" aria-label={t(`custom.${key}`)} value={colours[key].toLowerCase()} onChange={(e) => change(key, e.target.value)}
              onClick={(e) => {
                // A gamepad's press isn't one the browser opens its picker for, and the picker couldn't be used with it. The sliders can.
                if (!e.nativeEvent.isTrusted) setSliders({ open: true, key })
              }}
            />
            <span aria-hidden="true">{t(`custom.${key}`)}</span>
            <HexBox label={t('custom.hex', { colour: t(`custom.${key}`) })} value={colours[key]} onChange={(hex) => change(key, hex)} />
          </div>
        ))}
      </div>
      <div role="status" className="hint">
        {changed.length > 0 && <p>{t('custom.changed', { colours: changed.map((key) => t(`custom.${key}`)).join(', ') })}</p>}
        {!glow && <p>{t('custom.noGlow')}</p>}
      </div>
      <details open={sliders.open} onToggle={(e) => { const { open } = e.currentTarget; setSliders((s) => (s.open === open ? s : { ...s, open })) }}>
        <summary>{t('custom.sliders')}</summary>
        <div className="custom-sliders">
          <label className="field">
            {t('custom.colour')}
            <select value={sliders.key} onChange={(e) => setSliders({ open: true, key: e.target.value as ColourKey })}>
              {COLOUR_KEYS.map((key) => <option key={key} value={key}>{t(`custom.${key}`)}</option>)}
            </select>
          </label>
          <Sliders key={sliders.key} value={colours[sliders.key]} onChange={(hex) => change(sliders.key, hex)} />
        </div>
      </details>
      <ShareCode colours={colours} onUse={use} />
    </section>
  )
}

/** A colour typed as #rrggbb. Half of one changes nothing, and is gone again once the box is left. */
function HexBox({ label, value, onChange }: { label: string; value: string; onChange: (hex: string) => void }): ReactNode {
  const [typed, setTyped] = useState<string | null>(null)
  return (
    <input
      aria-label={label} className="custom-hex" spellCheck={false} maxLength={7} value={typed ?? value.toUpperCase()}
      onChange={(e) => {
        setTyped(e.target.value)
        const hex = `#${e.target.value.trim().replace(/^#/, '')}`
        if (isHex(hex)) onChange(hex)
      }}
      onBlur={() => setTyped(null)}
    />
  )
}

/** The same colour by hue, saturation and lightness, which arrow keys and a gamepad can change too. */
function Sliders({ value, onChange }: { value: string; onChange: (hex: string) => void }): ReactNode {
  // Kept apart from the colour, as grey has no hue and would forget the one that was chosen.
  const [kept, setKept] = useState<Hsl>(() => toHsl(value))
  const now = fromHsl(kept) === value.toLowerCase() ? kept : toHsl(value)
  const slide = (part: keyof Hsl, max: number): ReactNode => (
    <label className="field">
      {t(`custom.${part}`)}
      <input
        type="range" min={0} max={max} value={now[part]}
        onChange={(e) => {
          const next = { ...now, [part]: Number(e.target.value) }
          setKept(next)
          onChange(fromHsl(next))
        }}
      />
    </label>
  )
  return <>{slide('h', 359)}{slide('s', 100)}{slide('l', 100)}</>
}

function ShareCode({ colours, onUse }: { colours: CustomColours; onUse: (colours: CustomColours) => void }): ReactNode {
  const notice = useNotice()
  const [pasted, setPasted] = useState('')
  const [wrong, setWrong] = useState(false)
  const problem = useId()
  const code = themeCode(colours)
  return (
    <div className="custom-code">
      <div className="row wrap">
        <span>{t('custom.code')}</span>
        <code>{code}</code>
        <button type="button" className="btn small" onClick={() => { copy(code); notice(t('custom.copied')) }}>{t('custom.copy')}</button>
      </div>
      <form
        className="row wrap"
        onSubmit={(e) => {
          e.preventDefault()
          const read = readThemeCode(pasted)
          setWrong(!read)
          if (!read) return
          setPasted('')
          onUse(read)
        }}
      >
        <input
          aria-label={t('custom.paste')} placeholder={t('custom.paste')} spellCheck={false} maxLength={200} value={pasted}
          aria-invalid={wrong || undefined} aria-describedby={wrong ? problem : undefined}
          onChange={(e) => { setPasted(e.target.value); setWrong(false) }}
        />
        <button className="btn small" disabled={!pasted.trim()}>{t('custom.use')}</button>
      </form>
      {wrong && <p id={problem} className="bad" role="alert">{t('custom.badCode')}</p>}
    </div>
  )
}
