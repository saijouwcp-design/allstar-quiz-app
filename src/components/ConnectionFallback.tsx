import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react'
import { clearRuntimeSupabaseConfig, isRuntimeConfigUsed } from '../lib/supabase'

interface ConnectionFallbackProps {
  error: string | null
  loadingLabel: string
  onRetry?: () => void
}

export function ConnectionFallback({
  error,
  loadingLabel,
  onRetry,
}: ConnectionFallbackProps) {
  if (!error) {
    return (
      <div className="tv-studio-bg flex min-h-screen items-center justify-center p-6">
        <div className="text-center">
          <div className="mx-auto mb-4 h-12 w-12 animate-spin rounded-full border-4 border-amber-400/30 border-t-amber-400" />
          <p className="text-sm font-bold text-amber-200">{loadingLabel}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="tv-studio-bg flex min-h-screen items-center justify-center p-6 text-white">
      <div className="w-full max-w-lg rounded-3xl border-2 border-rose-500/60 bg-slate-950/95 p-7 shadow-2xl">
        <div className="mb-3 flex items-center gap-2.5 text-rose-300">
          <AlertTriangle className="h-6 w-6 shrink-0" />
          <h2 className="text-lg font-black">Supabase 同期エラー</h2>
        </div>

        <p className="rounded-xl border border-rose-500/40 bg-rose-950/50 p-3.5 text-sm leading-relaxed font-bold text-rose-100">
          {error}
        </p>

        <div className="mt-4 space-y-1.5 rounded-xl border border-slate-800 bg-slate-900/80 p-3.5 text-xs leading-relaxed text-slate-300">
          <p className="font-black text-amber-300">確認ポイント：</p>
          <p>1. Supabase の SQL Editor で `supabase/schema.sql`（または `migration_questions_storage.sql`）を実行済みか</p>
          <p>2. Project URL（`https://xxxx.supabase.co`）と `anon public` キーが正しいか</p>
        </div>

        <div className="mt-5 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => (onRetry ? onRetry() : window.location.reload())}
            className="flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-amber-400 px-4 py-3 text-sm font-black text-slate-950 hover:brightness-110"
          >
            <RefreshCw className="h-4 w-4" />
            再試行する
          </button>

          {isRuntimeConfigUsed && (
            <button
              type="button"
              onClick={() => {
                clearRuntimeSupabaseConfig()
                window.location.reload()
              }}
              className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-4 py-3 text-xs font-bold text-slate-200 hover:border-rose-400"
            >
              <RotateCcw className="h-4 w-4" />
              接続設定をリセット（DEMOへ戻す）
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
