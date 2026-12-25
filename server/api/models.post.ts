import {
  deleteModel,
  getModelCollection,
  loadFromDisk,
  upsertModel,
} from '../utils/config'

loadFromDisk()

interface ModelBody {
  action?: string
  id?: string
  label?: string
  hint?: string
}

export default defineEventHandler(async (event) => {
  const body = await readBody<ModelBody>(event).catch(() => ({}) as ModelBody)

  if (body.action === 'delete') {
    const id = String(body.id || '')
    if (!id) throw createError({ statusCode: 400, statusMessage: 'Missing model id' })

    try {
      deleteModel(id)
    } catch (error) {
      throw createError({
        statusCode: 400,
        statusMessage: error instanceof Error ? error.message : 'Could not delete that model',
      })
    }

    return { models: getModelCollection(), deleted: true }
  }

  const id = String(body.id ?? '').trim()
  if (!id) throw createError({ statusCode: 400, statusMessage: 'A model id is required' })

  try {
    upsertModel({
      id,
      label: typeof body.label === 'string' ? body.label : undefined,
      hint: typeof body.hint === 'string' ? body.hint : undefined,
    })
  } catch (error) {
    throw createError({
      statusCode: 400,
      statusMessage: error instanceof Error ? error.message : 'Could not save that model',
    })
  }

  return { models: getModelCollection() }
})