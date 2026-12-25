import { deletePrompt, getPromptCollection, upsertPrompt } from '../utils/config'

interface PromptBody {
  action?: string
  id?: string
  name?: string
  prompt?: string
}

export default defineEventHandler(async (event) => {
  const body = await readBody<PromptBody>(event).catch(() => ({}) as PromptBody)

  if (body.action === 'delete') {
    const id = String(body.id || '')
    if (!id) throw createError({ statusCode: 400, statusMessage: 'Missing id' })
    return { prompts: getPromptCollection(), deleted: deletePrompt(id) }
  }

  const prompt = String(body.prompt ?? '')
  if (!prompt.trim()) {
    throw createError({ statusCode: 400, statusMessage: 'Prompt text cannot be empty' })
  }

  // The saved entry comes back so the client can select exactly what was
  // written, rather than guessing that prompts[0] is the new one.
  const saved = upsertPrompt({ id: body.id || undefined, name: String(body.name ?? ''), prompt })
  return { prompts: getPromptCollection(), prompt: saved }
})