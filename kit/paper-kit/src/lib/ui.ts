import { z } from 'astro/zod'
import uiEn from '../../content/ui.en.json' with { type: 'json' }
import uiKo from '../../content/ui.ko.json' with { type: 'json' }
import { text } from './text.ts'

export type Lang = 'en' | 'ko'

const schema = z.object({
  site: text, home: text, navigation: text, skip: text, theme: text,
  fontNotice: text, fontLicences: text, copyright: text.optional(),
})

export type ShellUI = z.output<typeof schema>

function parseUi(value: unknown, lang: Lang): ShellUI {
  const result = schema.safeParse(value)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw new Error(`content/ui.${lang}.json:${issue.path.join('.') || '$'}: ${issue.message}`)
  }
  return result.data
}

export const shellUi: Record<Lang, ShellUI> = { en: parseUi(uiEn, 'en'), ko: parseUi(uiKo, 'ko') }
