import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const RUNTIME_CONFIG_KEY = 'allstar_supabase_runtime_config_v1'

interface RuntimeSupabaseConfig {
  url: string
  anonKey: string
}

export function normalizeSupabaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    return parsed.origin
  } catch {
    return trimmed.replace(/\/+$/, '')
  }
}

function readRuntimeConfig(): RuntimeSupabaseConfig | null {
  try {
    const raw = localStorage.getItem(RUNTIME_CONFIG_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<RuntimeSupabaseConfig>
    if (parsed.url && parsed.anonKey) {
      return {
        url: normalizeSupabaseUrl(parsed.url),
        anonKey: parsed.anonKey.trim(),
      }
    }
    return null
  } catch {
    return null
  }
}

export function saveRuntimeSupabaseConfig(url: string, anonKey: string) {
  localStorage.setItem(
    RUNTIME_CONFIG_KEY,
    JSON.stringify({
      url: normalizeSupabaseUrl(url),
      anonKey: anonKey.trim(),
    }),
  )
}

export function clearRuntimeSupabaseConfig() {
  localStorage.removeItem(RUNTIME_CONFIG_KEY)
}

export function formatSupabaseError(err: unknown): string {
  if (!err) return '不明なエラーが発生しました'
  if (err instanceof Error) {
    if (err.message.includes('Failed to fetch')) {
      return 'Supabase サーバーに接続できません。Project URL（https://xxxx.supabase.co）とネットワーク接続を確認してください。'
    }
    return err.message
  }
  if (typeof err === 'object') {
    const obj = err as { message?: string; code?: string; details?: string; hint?: string }
    const code = obj.code ?? ''
    const msg = obj.message ?? ''

    if (code === 'PGRST125') {
      return 'Project URL の形式が正しくありません（/rest/v1 などのパスを含めない「https://xxxx.supabase.co」のみを入力してください）。'
    }
    if (code === '42501') {
      return `権限エラー [42501]: ${msg}。Supabase の SQL Editor で GRANT 文（最新の schema.sql / migration_questions_storage.sql）を実行してください。`
    }
    if (code === '42P01' || code === 'PGRST205' || msg.includes('Could not find the table')) {
      return `テーブルが見つかりません（${msg}）。Supabase の SQL Editor で supabase/schema.sql（または migration_questions_storage.sql）を実行してください。`
    }
    if (code === 'PGRST116') {
      return 'game_state テーブルに初期行 (id=1) が存在しません。supabase/schema.sql を再実行してください。'
    }
    if (msg.toLowerCase().includes('invalid api key') || code === '401') {
      return 'Anon Key が無効です。Supabase の Project Settings -> API にある anon public キーを確認してください。'
    }
    if (msg) {
      return code ? `[${code}] ${msg}` : msg
    }
  }
  return String(err)
}

export async function testSupabaseConnection(
  url: string,
  anonKey: string,
): Promise<{ ok: true; normalizedUrl: string } | { ok: false; reason: string }> {
  const rawTrimmed = url.trim()
  const cleanKey = anonKey.trim()

  if (
    !rawTrimmed.startsWith('https://') &&
    !rawTrimmed.startsWith('http://127.0.0.1') &&
    !rawTrimmed.startsWith('http://localhost')
  ) {
    return {
      ok: false,
      reason: 'Project URL は「https://xxxx.supabase.co」の形式で入力してください。',
    }
  }

  if (rawTrimmed.includes('supabase.com/dashboard')) {
    return {
      ok: false,
      reason:
        'ダッシュボードのURLではなく、Project Settings -> Data API / API にある「https://xxxx.supabase.co」を入力してください。',
    }
  }

  const cleanUrl = normalizeSupabaseUrl(rawTrimmed)

  try {
    const testClient = createClient(cleanUrl, cleanKey)
    const { error: gsErr } = await testClient
      .from('game_state')
      .select('id')
      .eq('id', 1)
      .maybeSingle()

    if (gsErr) {
      return { ok: false, reason: formatSupabaseError(gsErr) }
    }

    const { error: qErr } = await testClient.from('questions').select('id').limit(1)
    if (qErr) {
      return { ok: false, reason: formatSupabaseError(qErr) }
    }

    return { ok: true, normalizedUrl: cleanUrl }
  } catch (err) {
    return { ok: false, reason: formatSupabaseError(err) }
  }
}

const envUrl = import.meta.env.VITE_SUPABASE_URL?.trim() ?? ''
const envAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() ?? ''

const envConfigured =
  Boolean(envUrl) &&
  Boolean(envAnonKey) &&
  !envUrl.includes('your-project-id') &&
  !envAnonKey.includes('your-anon-public-key')

const runtimeConfig = !envConfigured ? readRuntimeConfig() : null

const activeUrl = normalizeSupabaseUrl(envConfigured ? envUrl : (runtimeConfig?.url ?? ''))
const activeAnonKey = envConfigured ? envAnonKey : (runtimeConfig?.anonKey ?? '')

export const isSupabaseConfigured = Boolean(activeUrl) && Boolean(activeAnonKey)
export const isRuntimeConfigUsed = !envConfigured && Boolean(runtimeConfig)

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(activeUrl, activeAnonKey, {
      realtime: {
        params: {
          eventsPerSecond: 30,
        },
      },
    })
  : null
