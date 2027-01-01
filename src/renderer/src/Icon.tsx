import type { ReactNode } from 'react'
import { SHAPES } from './icon-shapes'
import './icons.css'

export type IconName = keyof typeof SHAPES

/** One of Obsidian's own icons, in the colours of the theme. Decoration, unless it has a label. */
export function Icon({ name, className = '', label }: { name: IconName; className?: string; label?: string }): ReactNode {
  return (
    <svg className={`icon-art icon-${name} ${className}`.trim()} viewBox="0 0 24 24" {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
      {SHAPES[name].map(([tone, path], i) => <path key={i} className={tone} d={path} />)}
    </svg>
  )
}
