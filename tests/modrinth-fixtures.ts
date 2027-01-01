/** What Modrinth answers, in the shape its documentation gives. */
import { createHash } from 'node:crypto'
import { MODRINTH_API, readVersion, type Version } from '../src/main/mods/modrinth'
import { json, type FakeWeb } from './mods-online'

export const hit = (id: string, title: string): object => ({
  project_id: id, project_type: 'mod', slug: title.toLowerCase(), title, description: `About ${title}`, author: 'jellysquid3', categories: ['fabric'],
  versions: ['1.20.1'], downloads: 1000, follows: 5, icon_url: `https://cdn.modrinth.com/data/${id}/icon.png`, latest_version: 'V1', license: 'MIT',
  client_side: 'required', server_side: 'optional', date_created: '2024-01-01T00:00:00Z', date_modified: '2024-05-01T00:00:00Z'
})

export const modrinthVersion = (
  project: string, id: string, file: { sha512: string | null; size: unknown; filename?: string }, extra: object = {}
): object => ({
  id, project_id: project, author_id: 'A1', name: `Release ${id}`, version_number: '1.0.0', changelog: null, changelog_url: null, dependencies: [],
  game_versions: ['1.20.1'], version_type: 'release', loaders: ['fabric'], featured: false, status: 'listed', requested_status: null,
  date_published: '2024-05-01T00:00:00Z', downloads: 10,
  files: [{
    hashes: { sha1: 'f'.repeat(40), sha512: file.sha512 }, url: `https://cdn.modrinth.com/data/${project}/versions/${id}/${project}-${id}.jar`,
    filename: file.filename ?? `${project}-${id}.jar`, primary: true, size: file.size, file_type: null
  }],
  ...extra
})

interface Offered {
  id: string
  title: string
  versions: { id: string; number?: string; day?: number; jar?: string; loaders?: string[]; gameVersions?: string[]; needs?: object[] }[]
}

/** Puts projects on a stand-in for Modrinth: their versions for any loader and game, each version by its id, and each file. */
export function offerModrinth(web: FakeWeb, projects: Offered[]): { id: string; versions: Version[] }[] {
  return projects.map(({ id, title, versions }) => {
    const raw = versions.map((v) => {
      const jar = Buffer.from(v.jar ?? `${id} ${v.id}`)
      const made = modrinthVersion(id, v.id, { sha512: createHash('sha512').update(jar).digest('hex'), size: jar.length }, {
        version_number: v.number ?? v.id, date_published: `2024-05-${String(v.day ?? 5).padStart(2, '0')}T00:00:00Z`,
        loaders: v.loaders ?? ['fabric'], game_versions: v.gameVersions ?? ['1.20.1'],
        dependencies: (v.needs ?? []).map((need) => ({ version_id: null, project_id: null, file_name: null, dependency_type: 'required', ...need }))
      })
      web.pages.set(`${MODRINTH_API}/version/${v.id}`, json(made))
      web.pages.set(`https://cdn.modrinth.com/data/${id}/versions/${v.id}/${id}-${v.id}.jar`, { body: jar })
      return made
    })
    web.pages.set(`${MODRINTH_API}/project/${id}`, json({ id, slug: id.toLowerCase(), title, project_type: 'mod' }))
    // Modrinth does the choosing by loader and game version. Here every version is sent, as if it had none to leave out.
    for (const loaders of [['fabric'], ['forge'], ['neoforge'], ['quilt', 'fabric']]) {
      for (const game of ['1.20.1', '1.21']) {
        const query = new URLSearchParams({ loaders: JSON.stringify(loaders), game_versions: JSON.stringify([game]), include_changelog: 'false' })
        web.pages.set(`${MODRINTH_API}/project/${id}/version?${query.toString()}`, json(raw))
      }
    }
    return { id, versions: raw.map((v) => readVersion(v)).filter((v) => v !== null) }
  })
}
