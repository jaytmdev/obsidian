/** The part of js-yaml Obsidian uses. The package has no types of its own. */
declare module 'js-yaml' {
  export function load(text: string, options?: { json?: boolean }): unknown
}
