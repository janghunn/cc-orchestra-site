import { z } from 'astro/zod'

export const text = z.string().trim().min(1).max(1500)
