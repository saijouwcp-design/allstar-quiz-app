import { useEffect, useMemo, useRef, useState } from 'react'
import { Trophy, Users } from 'lucide-react'
import { ConnectionFallback } from '../components/ConnectionFallback'
import { HostControlPanel } from '../components/HostControlPanel'
import { useQuizRoom } from '../hooks/useQuizRoom'
import { closeThinkingToAnswerCheck } from '../lib/quizService'
import { computeRankings, formatTimeMs } from '../lib/ranking'
import { soundEngine } from '../lib/soundEngine'

export function AdminPage() {
  const {
    gameState,
    questions,
    participants,
    answers,
    clockOffsetMs,
    loading,
    error,
    reload,
  } = useQuizRoom({
    includeHostData: true,
  })
  const [muted, setMuted] = useState(true)
  const [showQrOnWaiting, setShowQrOnWaiting] = useState(true)
  const [autoCloseOnZero, setAutoCloseOnZero] = useState(true)
  const autoClosedRef = useRef<string | null>(null)

  useEffect(() => {
    soundEngine.setMuted(muted)
  }, [muted])

  useEffect(() => {
    if (!gameState || gameState.status !== 'thinking' || !autoCloseOnZero) return
    const startedMs = gameState.thinking_started_at
      ? new Date(gameState.thinking_started_at).getTime()
      : Date.now()
    const targetEnd = startedMs + gameState.thinking_duration_sec * 1000

    const id = window.setInterval(() => {
      const adjustedNow = Date.now() + clockOffsetMs
      if (adjustedNow >= targetEnd && autoClosedRef.current !== gameState.question_id) {
        autoClosedRef.current = gameState.question_id
        void closeThinkingToAnswerCheck()
      }
    }, 150)

    return () => window.clearInterval(id)
  }, [autoCloseOnZero, clockOffsetMs, gameState])

  const periodTop5 = useMemo(() => {
    if (!gameState) return []
    return computeRankings(participants, answers, gameState.current_period).slice(0, 5)
  }, [answers, gameState, participants])

  if (loading || !gameState) {
    return (
      <ConnectionFallback
        error={error}
        loadingLabel="運営パネルを読み込み中..."
        onRetry={() => void reload()}
      />
    )
  }

  return (
    <div className="tv-studio-bg min-h-screen px-4 py-6 text-white">
      <div className="mx-auto grid max-w-5xl gap-6 md:grid-cols-12">
        <div className="space-y-4 md:col-span-7">
          <div className="flex items-center justify-between rounded-2xl border border-amber-400/30 bg-slate-950/90 px-4 py-3">
            <div>
              <h1 className="text-gold-gradient text-lg font-black">
                運営操作専用パネル
              </h1>
              <p className="text-[11px] text-slate-400">
                別タブの投影スクリーン（/screen）をリアルタイム制御します
              </p>
            </div>
            <button
              type="button"
              onClick={() => setAutoCloseOnZero((v) => !v)}
              className={`cursor-pointer rounded-full px-3 py-1 text-[11px] font-black ${
                autoCloseOnZero
                  ? 'bg-cyan-500 text-slate-950'
                  : 'bg-slate-800 text-slate-300'
              }`}
            >
              0秒自動締切: {autoCloseOnZero ? 'ON' : 'OFF'}
            </button>
          </div>

          {error && (
            <div className="rounded-xl border border-rose-500/60 bg-rose-950/70 p-3 text-xs font-bold text-rose-200">
              同期警告: {error}
            </div>
          )}

          <HostControlPanel
            gameState={gameState}
            questions={questions}
            participants={participants}
            answers={answers}
            showQrOnWaiting={showQrOnWaiting}
            onToggleQrOnWaiting={() => setShowQrOnWaiting((v) => !v)}
            muted={muted}
            onToggleMuted={() => setMuted((v) => !v)}
            onQuestionsChanged={() => void reload()}
            onResetCompleted={() => void reload()}
          />
        </div>

        {/* 運営用ライブモニター（現在の問題＆暫定TOP5） */}
        <div className="space-y-4 md:col-span-5">
          {gameState.question_title && (
            <div className="rounded-2xl border border-amber-400/30 bg-slate-950/90 p-4">
              <p className="text-[11px] font-bold text-amber-300">
                現在ステージに読込中の問題（P{gameState.current_period}-
                {gameState.is_practice
                  ? `練習${gameState.current_question_number}`
                  : `Q${gameState.current_question_number}`}
                ）
              </p>
              <p className="mt-1 text-sm font-black text-white">
                {gameState.question_title}
              </p>
              {gameState.preset_correct_answer && (
                <p className="mt-2 inline-block rounded bg-emerald-500/20 px-2 py-0.5 text-xs font-black text-emerald-300">
                  事前設定の正解：{gameState.preset_correct_answer}
                </p>
              )}
            </div>
          )}

          <div className="rounded-2xl border border-cyan-400/30 bg-slate-950/90 p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-black text-cyan-300">
                <Trophy className="h-4 w-4 text-amber-300" />
                第{gameState.current_period}ピリオド 暫定TOP5
              </span>
              <span className="flex items-center gap-1 text-xs font-bold text-slate-300">
                <Users className="h-3.5 w-3.5" />
                {participants.length}人
              </span>
            </div>

            {periodTop5.length === 0 ? (
              <p className="py-4 text-center text-xs text-slate-500">まだ回答データがありません</p>
            ) : (
              <div className="space-y-2">
                {periodTop5.map((row) => (
                  <div
                    key={row.participantId}
                    className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900/90 px-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="font-display font-black text-amber-300">
                        #{row.rank}
                      </span>
                      <span className="font-bold text-white">{row.nickname}</span>
                    </div>
                    <div className="font-mono-num text-right">
                      <span className="font-black text-amber-300">{row.correctCount}問</span>
                      <span className="ml-2 text-cyan-300">
                        {formatTimeMs(row.totalTimeMs, 3)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
