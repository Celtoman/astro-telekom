import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { adminNavigation, activeNavigationGroup } from '../apps/admin/src/lib/admin-navigation.mjs'
import { workspaceRoute, isWorkspacePath } from '../apps/admin/src/lib/admin-workspace-routes.mjs'
import { requestJson } from '../apps/admin/src/lib/admin-api.mjs'

const source = path => readFileSync(join(import.meta.dirname, '../apps/admin/src', path), 'utf8')
const model = () => import('../apps/admin/src/lib/robots-editor.mjs')

test('SEO robots has a protected entrypoint and a separate publication action', () => {
  const robots = adminNavigation.find(item => item.id === 'seo').children.find(item => item.id === 'seo-robots')
  assert.equal(robots?.href, '/seo/robots')
  assert.equal(activeNavigationGroup(adminNavigation, robots.id), 'seo')
  assert.ok(isWorkspacePath(robots.href))
  assert.equal(workspaceRoute(robots.href + '/').screen, robots.id)
  assert.match(source('pages/seo/robots.astro'), /<AdminWorkspace .*initialPath="\/seo\/robots" client:load/)
  assert.match(source('components/AdminWorkspace.tsx'), /"seo-robots": .*import\("\.\/RobotsApp"\)/)
  assert.match(source('components/AdminShell.tsx'), /active !== "seo-robots" && <div[^>]*>\s*\{user \? <PublicationIndicator/)
  const app = source('components/RobotsApp.tsx')
  assert.match(app, /useNewsSite\(apiUrl\)/)
  assert.match(source('components/useRobotsEditor.ts'), /useUnsavedChanges\(dirty\)/)
  assert.doesNotMatch(app, /\/publication|dangerouslySetInnerHTML|localStorage|sessionStorage/)
})

test('robots preview does not announce a change to global publication', async () => {
  const saved = globalThis.window
  const events = []
  globalThis.window = new EventTarget()
  for (const name of ['admin:publication-changed','admin:navigation-invalidated']) {
    window.addEventListener(name, () => events.push(name))
  }
  try {
    const post = path => requestJson('/api', path, { method: 'POST', body: {} }, async () => Response.json({}))
    await post('/admin/sites/site/robots/preview')
    assert.deepEqual(events, [])
    await post('/admin/sites/site/robots/publish')
    assert.ok(!events.includes('admin:publication-changed'))
    await post('/admin/sites/site/some-other-publish')
    assert.ok(events.includes('admin:publication-changed'))
  } finally { globalThis.window = saved }
})

test('robots editor allows invalid drafts, blocks stale, pending and unchanged publications', async () => {
  const { robotsActions } = await model()
  const state = { revision: 1, dirty: false, busy: false, conflict: false, pending: false, published: { digest: 'live' },
    preview: { digest: 'new', bytes: 42, errors: [], warnings: [{ line: 2 }] } }
  const action = overrides => robotsActions({ ...state, ...overrides })
  const broken = { ...state.preview, errors: [{ line: 1 }] }
  assert.equal(action({}).canPublish, true)
  assert.equal(action({ dirty: true, preview: broken }).canSave, true)
  assert.equal(action({ dirty: true, published: null }).canSave, true)
  assert.equal(action({ dirty: true, preview: { ...broken, bytes: 500001 } }).canSave, false)
  for (const override of [{ busy:true }, { conflict:true }, { pending:true }]) {
    assert.equal(action({ ...override, dirty:true }).canSave, false)
    assert.equal(action(override).canPublish, false)
  }
  for (const override of [{ revision:0 }, { dirty:true }, { published:null }, { preview:null }, { preview:broken }, { published:{ digest:'new' } }]) {
    assert.equal(action(override).canPublish, false)
  }
})

test('robots line selection skips newlines and pasted Sitemap is moved only for a single matching URL', async () => {
  const { lineRange, splitRobotsPaste } = await model()
  const origin = 'https://test.example'
  const text = '# Москва\n\nUser-agent: *\nDisallow: /'
  assert.equal(text.slice(...lineRange(text, 4)), 'Disallow: /')
  const map = '\nSitemap: ' + origin + '/sitemap.xml'
  assert.equal(splitRobotsPaste(text + map + '\n', origin), text)
  assert.equal(splitRobotsPaste(text + map + map, origin), null)
  assert.equal(splitRobotsPaste(text + map, 'https://other.example'), null)
})
