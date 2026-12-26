import type { CSSProperties, ReactNode } from 'react'

/** Obsidian's own icons, drawn once for dark backgrounds and once for light ones. */
const files = import.meta.glob<string>('./brand/{dark,light}/*.svg', { eager: true, query: '?url', import: 'default' })

export type IconName =
  | 'add' | 'back' | 'downloads' | 'favorite' | 'folder' | 'forward' | 'home' | 'library' | 'logo' | 'profile'
  | 'refresh' | 'search' | 'settings' | 'store'

const url = (mode: 'dark' | 'light', name: IconName): string => `url("${files[`./brand/${mode}/${name}.svg`]}")`

/** Decoration, unless it has a label. The theme decides which drawing shows, in style.css. */
export function Icon({ name, className = '', label }: { name: IconName; className?: string; label?: string }): ReactNode {
  const style = { '--dark': url('dark', name), '--light': url('light', name) } as CSSProperties
  return <span className={`icon-art ${className}`} style={style} {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })} />
}
