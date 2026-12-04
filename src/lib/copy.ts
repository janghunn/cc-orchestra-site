import { appendFileSync, readFileSync } from 'node:fs'

const { pages, facts } = JSON.parse(readFileSync(process.env.CC_SITE_COPY!, 'utf8'))

export function pageCopy(page: string, lang: 'en' | 'ko') {
  const data = Object.hasOwn(pages, page) && Object.hasOwn(pages[page], lang) && pages[page][lang]
  if (!data) throw new Error(`unknown page copy ${page} (${lang})`)

  function record(path: string) {
    appendFileSync(process.env.CC_SITE_ACCESS!, JSON.stringify([page, lang, path]) + '\n')
  }

  function lookup(path: string, track = true) {
    const view = path.startsWith('$')
    let value = view ? data.view : data.copy
    for (const key of (view ? path.slice(1) : path).split('.')) {
      if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) {
        throw new Error(`missing content key ${path} (${lang})`)
      }
      value = value[key]
    }
    if (track && !view) record(path)
    return value
  }

  function string(path: string, key: 'rich' | 'plain' | 'caption' | 'raw') {
    lookup(path)
    const values = path.startsWith('$') ? data.viewStrings : data.strings
    const value = Object.hasOwn(values, path) && values[path][key]
    if (typeof value !== 'string') throw new Error(`${page} (${lang}) ${path}: expected a string`)
    return value
  }

  function u(path: string) {
    const value = string(path, 'raw')
    if (!/^https:\/\/[A-Za-z0-9.-]+(\/[^\s"<>]*)?$/.test(value)) {
      throw new Error(`${page} (${lang}) ${path}: not an absolute https:// URL`)
    }
    return value
  }

  function f(path: string) {
    if (!Object.hasOwn(facts, path)) throw new Error(`unknown facts path: {{f:${path}}}`)
    record(`$facts.${path}`)
    return facts[path]
  }

  function items(path: string): string[] {
    const value = lookup(path, false)
    if (!Array.isArray(value)) throw new Error(`${page} (${lang}) ${path}: expected an array`)
    return value.map((_, index) => `${path}.${index}`)
  }

  function v(path: string) {
    const value = lookup(path)
    if (value === null || typeof value === 'object') throw new Error(`${page} (${lang}) ${path}: expected a value`)
    return value
  }

  const urls = new Proxy<Record<string, string>>(data.urls, {
    get(target, key) {
      if (!Object.hasOwn(target, key)) throw new Error(`unknown build variable {{${String(key)}}}`)
      return target[key as string]
    },
  })

  return {
    page, lang, urls, nav: data.view.nav,
    route: data.route, alternates: data.alternates, headScript: data.headScript,
    t: (path: string) => string(path, 'rich'),
    a: (path: string) => string(path, 'plain'),
    cap: (path: string) => string(path, 'caption'),
    v, u, f, items,
  }
}

export type PageCopy = ReturnType<typeof pageCopy>
