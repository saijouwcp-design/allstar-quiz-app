import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckCircle2, Clock, ShieldCheck, Sparkles, Trophy, User, XCircle } from 'lucide-react'
import { ConnectionFallback } from '../components/ConnectionFallback'
import { useQuizRoom } from '../hooks/useQuizRoom'
import { useWakeLock } from '../hooks/useWakeLock'
import {
  fetchParticipantByToken,
  fetchParticipantPeriodCorrectCount,
  fetchParticipantQuestionAnswer,
  registerParticipant,
  submitAnswer,
} from '../lib/quizService'
import { CHOICE_META, CHOICES, formatTimeMs } from '../lib/ranking'
import type { Answer, Choice, GameState, Participant } from '../types/quiz'

const CLIENT_TOKEN_KEY = 'allstar_quiz_client_token_v1'

function getOrCreateClientToken(): string {
  try {
    const existing = localStorage.getItem(CLIENT_TOKEN_KEY)
    if (existing) return existing
    const created = crypto.randomUUID()
    localStorage.setItem(CLIENT_TOKEN_KEY, created)
    return created
  } catch {
    return crypto.randomUUID()
  }
}

export function ParticipantPage() {
  const [clientToken] = useState<string>(() => getOrCreateClientToken())
  const [participant, setParticipant] = useState<Participant | null>(null)
  const [nicknameInput, setNicknameInput] = useState('')
  const [joining, setJoining] = useState(false)
  const [joinError, setJoinError] = useState<string | null>(null)
  const [checkingSession, setCheckingSession] = useState(true)

  const [periodCorrectCount, setPeriodCorrectCount] = useState(0)
  const [currentAnswer, setCurrentAnswer] = useState<Answer | null>(null)
  const [pendingChoice, setPendingChoice] = useState<Choice | null>(null)
  const [pendingTimeMs, setPendingTimeMs] = useState<number | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const questionStartPerfRef = useRef<{ questionId: string; startedAtPerf: number } | null>(null)
  const isSubmittingRef = useRef(false)
  const participantRef = useRef<Participant | null>(null)
  participantRef.current = participant

  const { isSupported: wakeLockSupported, isActive: wakeLockActive, requestWakeLock } =
    useWakeLock(Boolean(participant))

  const syncParticipantStats = useCallback(async (p: Participant, state: GameState) => {
    try {
      const [ans, count] = await Promise.all([
        fetchParticipantQuestionAnswer(p.id, state.question_id),
        fetchParticipantPeriodCorrectCount(p.id, state.current_period),
      ])
      setCurrentAnswer(ans)
      setPeriodCorrectCount(count)
    } catch {
      // ignore transient error
    }
  }, [])

  const { gameState, loading, error, reload } = useQuizRoom({
    includeHostData: false,
    onQuestionStartSignal: (nextState) => {
      questionStartPerfRef.current = {
        questionId: nextState.question_id,
        startedAtPerf: performance.now(),
      }
      isSubmittingRef.current = false
      setCurrentAnswer(null)
      setPendingChoice(null)
      setPendingTimeMs(null)
      setSubmitError(null)
    },
    onStateChange: (nextState) => {
      if (
        nextState.status === 'thinking' &&
        questionStartPerfRef.current?.questionId !== nextState.question_id
      ) {
        const startedAtMs = nextState.thinking_started_at
          ? new Date(nextState.thinking_started_at).getTime()
          : Date.now()
        const offsetMs = Math.max(0, Date.now() - startedAtMs)
        questionStartPerfRef.current = {
          questionId: nextState.question_id,
          startedAtPerf: performance.now() - offsetMs,
        }
      }

      if (participantRef.current) {
        void syncParticipantStats(participantRef.current, nextState)
      }
    },
    onDataReset: () => {
      isSubmittingRef.current = false
      setCurrentAnswer(null)
      setPendingChoice(null)
      setPendingTimeMs(null)
      setSubmitError(null)
      setPeriodCorrectCount(0)
      void fetchParticipantByToken(clientToken).then((found) => {
        if (!found) {
          setParticipant(null)
        }
      })
    },
  })

  useEffect(() => {
    let active = true
    void fetchParticipantByToken(clientToken)
      .then((found) => {
        if (!active) return
        if (found) {
          setParticipant(found)
          setNicknameInput(found.nickname)
        }
      })
      .finally(() => {
        if (active) setCheckingSession(false)
      })
    return () => {
      active = false
    }
  }, [clientToken])

  useEffect(() => {
    if (participant && gameState) {
      void syncParticipantStats(participant, gameState)
    }
  }, [participant, gameState, syncParticipantStats])

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault()
    if (joining) return
    const trimmed = nicknameInput.trim()
    if (!trimmed) {
      setJoinError('ニックネームまたはチーム名を入力してください')
      return
    }
    setJoining(true)
    setJoinError(null)
    try {
      void requestWakeLock()
      const created = await registerParticipant(trimmed, clientToken)
      setParticipant(created)
    } catch (err) {
      setJoinError(err instanceof Error ? err.message : '参加登録に失敗しました')
    } finally {
      setJoining(false)
    }
  }

  const sendChoice = async (choice: Choice, elapsedMs: number) => {
    if (!participant || !gameState) return
    try {
      const saved = await submitAnswer({
        participantId: participant.id,
        period: gameState.current_period,
        questionId: gameState.question_id,
        questionNumber: gameState.current_question_number,
        isPractice: Boolean(gameState.is_practice),
        choice,
        responseTimeMs: elapsedMs,
      })
      setCurrentAnswer(saved)
      setPendingChoice(null)
      setPendingTimeMs(null)
      setSubmitError(null)
    } catch {
      setSubmitError('通信が不安定です。下のボタンから再送信してください。')
    }
  }

  const handleTapChoice = (choice: Choice) => {
    if (!participant || !gameState) return
    if (gameState.status !== 'thinking') return
    if (currentAnswer || pendingChoice || isSubmittingRef.current) return

    isSubmittingRef.current = true
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate(35)
    }

    const startPerf =
      questionStartPerfRef.current?.questionId === gameState.question_id
        ? questionStartPerfRef.current.startedAtPerf
        : performance.now()
    const elapsedMs = Math.max(1, Math.round(performance.now() - startPerf))

    setPendingChoice(choice)
    setPendingTimeMs(elapsedMs)
    setSubmitError(null)
    void sendChoice(choice, elapsedMs)
  }

  // 初期ロード中・接続エラー
  if (checkingSession || loading || (!gameState && error)) {
    return (
      <ConnectionFallback
        error={error}
        loadingLabel="クイズ会場に接続中..."
        onRetry={() => void reload()}
      />
    )
  }

  // 参加登録（ニックネーム入力のみ）
  if (!participant) {
    return (
      <div className="tv-studio-bg quiz-touch-guard relative flex min-h-dvh flex-col items-center justify-center overflow-hidden px-5 py-8">
        <div className="tv-grid-overlay pointer-events-none absolute inset-0 opacity-60" />

        <div className="relative z-10 w-full max-w-md rounded-3xl border border-amber-400/40 bg-slate-950/90 p-7 shadow-[0_0_60px_rgba(251,191,36,0.18)] backdrop-blur-md">
          <div className="mb-6 text-center">
            <div className="mx-auto mb-3 inline-flex items-center gap-1.5 rounded-full border border-cyan-400/40 bg-cyan-500/10 px-3.5 py-1 text-xs font-bold tracking-widest text-cyan-300">
              <Sparkles className="h-3.5 w-3.5" />
              4択早押しクイズ
            </div>
            <h1 className="text-gold-gradient text-2xl font-black tracking-tight sm:text-3xl">
              {gameState?.event_title || '忘年会オールスター感謝祭'}
            </h1>
            <p className="mt-2 text-xs text-slate-400">
              ニックネームまたはチーム名を入力してエントリー
            </p>
          </div>

          <form onSubmit={handleJoin} className="space-y-4">
            <div>
              <label
                htmlFor="nickname-input"
                className="mb-1.5 block text-xs font-bold tracking-wider text-amber-300"
              >
                ニックネーム（またはチーム名）
              </label>
              <input
                id="nickname-input"
                type="text"
                maxLength={24}
                autoComplete="off"
                placeholder="例：たなか / Aチーム"
                value={nicknameInput}
                onChange={(e) => setNicknameInput(e.target.value)}
                className="w-full rounded-2xl border-2 border-slate-700 bg-slate-900/90 px-4 py-4 text-lg font-bold text-white placeholder-slate-500 outline-none transition focus:border-amber-400 focus:ring-2 focus:ring-amber-400/30"
              />
            </div>

            {joinError && (
              <p className="rounded-xl border border-rose-500/40 bg-rose-950/60 px-3 py-2 text-xs font-bold text-rose-300">
                {joinError}
              </p>
            )}

            <button
              type="submit"
              disabled={joining}
              className="w-full cursor-pointer rounded-2xl bg-gradient-to-r from-amber-400 via-yellow-300 to-amber-500 py-4 text-lg font-black text-slate-950 shadow-[0_0_30px_rgba(251,191,36,0.45)] transition active:scale-[0.98] disabled:opacity-60"
            >
              {joining ? '参加中...' : 'クイズに参加する！'}
            </button>
          </form>

          <p className="mt-5 text-center text-[11px] leading-relaxed text-slate-500">
            ※ 回答中の誤操作・画面スリープ防止機能付き
            <br />※ 1問につき1回のみ回答できます
          </p>
        </div>
      </div>
    )
  }

  const status = gameState?.status ?? 'waiting'
  const isPractice = Boolean(gameState?.is_practice)
  const effectiveChoice = currentAnswer?.choice ?? pendingChoice
  const effectiveTimeMs = currentAnswer?.response_time_ms ?? pendingTimeMs
  const isThinking = status === 'thinking'
  const isClosed = status === 'closed'
  const isAnswerCheck = status === 'answercheck' || status === 'answer_check'
  const isReveal = status === 'reveal'
  const showAnswerResult =
    (isReveal || (status === 'answer_check' && Boolean(gameState?.correct_choice))) &&
    Boolean(gameState?.correct_choice)
  const canTapButtons = isThinking && !effectiveChoice

  return (
    <div className="tv-studio-bg quiz-touch-guard flex h-dvh flex-col overflow-hidden">
      {/* 上部コンパクトステータスバー */}
      <header className="z-20 flex shrink-0 items-center justify-between border-b border-amber-400/25 bg-slate-950/90 px-3.5 py-2.5 backdrop-blur">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-amber-400/15 text-amber-300">
            <User className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-black text-white">
              {participant.nickname}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {wakeLockSupported && (
            <button
              type="button"
              onClick={() => void requestWakeLock()}
              title="画面スリープ防止"
              className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold transition ${
                wakeLockActive
                  ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-slate-700 bg-slate-800/80 text-slate-400'
              }`}
            >
              <ShieldCheck className="h-3 w-3" />
              {wakeLockActive ? '常時ON' : 'スリープ防止'}
            </button>
          )}
          <div className="flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-amber-500/15 px-3 py-1">
            <Trophy className="h-3.5 w-3.5 text-amber-300" />
            <span className="text-[11px] font-bold text-amber-200">
              P{gameState?.current_period ?? 1} 正解
            </span>
            <span className="font-mono-num text-sm font-black text-amber-300">
              {periodCorrectCount}
            </span>
          </div>
        </div>
      </header>

      {/* メインエリア */}
      <main className="relative flex flex-1 flex-col overflow-hidden p-3">
        {/* 1. 出題中 & 未回答: 画面いっぱいの4択ボタン */}
        {canTapButtons && (
          <div className="flex h-full flex-col gap-2.5">
            <div
              className={`flex shrink-0 items-center justify-between rounded-xl border px-3.5 py-2 ${
                isPractice
                  ? 'border-fuchsia-400/60 bg-fuchsia-950/60'
                  : 'border-cyan-400/40 bg-cyan-950/50'
              }`}
            >
              <span
                className={`text-xs font-black tracking-wider ${
                  isPractice ? 'text-fuchsia-200' : 'text-cyan-300'
                }`}
              >
                {isPractice
                  ? `🧪 第${gameState?.current_period}ピリオド・練習問題（スコア対象外）`
                  : `第${gameState?.current_period}ピリオド・第${gameState?.current_question_number}問`}
              </span>
              <span className="animate-pulse rounded-full bg-rose-600 px-2.5 py-0.5 text-[11px] font-black text-white">
                回答受付中！
              </span>
            </div>

            {gameState?.question_title && (
              <div className="shrink-0 rounded-xl border border-slate-700/80 bg-slate-900/80 px-3.5 py-2 text-center text-sm font-bold text-amber-100">
                {gameState.question_title}
              </div>
            )}

            <div className="grid flex-1 grid-cols-2 grid-rows-2 gap-3.5 pb-1">
              {CHOICES.map((choice) => {
                const meta = CHOICE_META[choice]
                return (
                  <button
                    key={choice}
                    type="button"
                    onClick={() => handleTapChoice(choice)}
                    className={`quiz-touch-guard relative flex flex-col items-center justify-center rounded-3xl border-2 bg-gradient-to-br ${meta.bgGradient} ${meta.border} ${meta.glow} cursor-pointer shadow-xl transition-transform duration-75 active:scale-95`}
                  >
                    <span className="font-display text-6xl font-black tracking-tight text-white drop-shadow-[0_4px_12px_rgba(0,0,0,0.65)] sm:text-7xl">
                      {choice}
                    </span>
                    <span className="mt-1.5 rounded-full bg-black/30 px-3 py-0.5 text-xs font-bold tracking-widest text-white/90">
                      TAP!
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* 2. 回答完了ロック画面（シンキングタイム中・締切後・アンサーチェック・正解発表） */}
        {!canTapButtons && (isThinking || isClosed || isAnswerCheck || isReveal) && effectiveChoice && (
          <div className="flex flex-1 flex-col items-center justify-center px-3">
            <div className="w-full max-w-sm rounded-3xl border-2 border-amber-400/50 bg-slate-950/90 p-7 text-center shadow-[0_0_50px_rgba(251,191,36,0.2)]">
              <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 shadow-lg">
                <CheckCircle2 className="h-10 w-10 text-white" />
              </div>

              {isPractice && (
                <div className="mb-3 inline-flex items-center rounded-full border border-fuchsia-400/60 bg-fuchsia-500/20 px-3 py-1 text-xs font-black text-fuchsia-200">
                  🧪 練習問題（スコア対象外）
                </div>
              )}
              <p className="text-xl font-black text-white">回答完了！</p>
              <p className="mt-2 font-mono-num text-lg font-extrabold text-amber-300">
                （回答タイム：
                {effectiveTimeMs !== null ? formatTimeMs(effectiveTimeMs, 2) : '--'}）
              </p>
              {effectiveTimeMs !== null && (
                <p className="mt-0.5 font-mono-num text-xs text-slate-400">
                  詳細記録: {formatTimeMs(effectiveTimeMs, 3)}
                </p>
              )}

              <div className="mt-5 flex items-center justify-center gap-3 rounded-2xl border border-slate-800 bg-slate-900/90 py-3">
                <span className="text-xs font-bold text-slate-400">あなたの選択</span>
                <span
                  className={`font-display flex h-11 w-11 items-center justify-center rounded-xl text-2xl font-black text-white ${CHOICE_META[effectiveChoice].badgeBg}`}
                >
                  {effectiveChoice}
                </span>
              </div>

              {submitError && pendingChoice && pendingTimeMs !== null && (
                <div className="mt-4 space-y-2">
                  <p className="text-xs font-bold text-rose-300">{submitError}</p>
                  <button
                    type="button"
                    onClick={() => void sendChoice(pendingChoice, pendingTimeMs)}
                    className="w-full rounded-xl bg-amber-400 py-2.5 text-sm font-black text-slate-950"
                  >
                    回答を再送信する
                  </button>
                </div>
              )}

              {/* 正解発表結果 */}
              {showAnswerResult && gameState?.correct_choice && (
                <div className="mt-5">
                  {effectiveChoice === gameState.correct_choice ? (
                    <div className="rounded-2xl border-2 border-amber-300 bg-gradient-to-r from-amber-500/25 to-yellow-500/25 px-4 py-3 text-amber-200 shadow-[0_0_25px_rgba(251,191,36,0.35)]">
                      <p className="text-lg font-black">
                        {isPractice ? '🎉 正解！！（練習）' : '🎉 正解！！ +1'}
                      </p>
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-slate-700 bg-slate-900/90 px-4 py-3 text-slate-300">
                      <p className="flex items-center justify-center gap-1.5 text-sm font-bold text-rose-300">
                        <XCircle className="h-4 w-4" />
                        残念… 正解は「{gameState.correct_choice}」
                      </p>
                    </div>
                  )}
                </div>
              )}

              <p className="mt-5 text-xs font-bold text-slate-400">
                {isPractice
                  ? '※ 練習問題のためスコア・順位には加算されません'
                  : '※ この問題はロックされました（押し直し不可）'}
              </p>
            </div>
          </div>
        )}

        {/* 3. タイムアップ未回答（締切・アンサーチェック・正解発表） */}
        {!canTapButtons && (isClosed || isAnswerCheck || isReveal) && !effectiveChoice && (
          <div className="flex flex-1 flex-col items-center justify-center px-3">
            <div className="w-full max-w-sm rounded-3xl border border-slate-700 bg-slate-950/90 p-7 text-center">
              <Clock className="mx-auto mb-3 h-12 w-12 text-rose-400" />
              <p className="text-xl font-black text-white">回答受付終了！</p>
              <p className="mt-2 text-sm text-slate-400">
                {showAnswerResult && gameState?.correct_choice
                  ? `正解は「${gameState.correct_choice}」でした`
                  : isAnswerCheck
                    ? 'アンサーチェック中... 正解発表をお待ちください'
                    : '次の案内をお待ちください...'}
              </p>
            </div>
          </div>
        )}

        {/* 4. 待機中 / ランキング発表中（ボタンは押せない状態） */}
        {!isThinking && !isClosed && !isAnswerCheck && !isReveal && (
          <div className="flex flex-1 flex-col items-center justify-center px-3">
            <div className="w-full max-w-sm rounded-3xl border border-cyan-400/30 bg-slate-950/85 p-8 text-center shadow-[0_0_50px_rgba(0,229,255,0.12)]">
              <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full border-2 border-amber-400/50 bg-amber-400/10">
                <div className="h-4 w-4 animate-ping rounded-full bg-amber-400" />
              </div>

              <p className="text-xs font-extrabold tracking-widest text-cyan-300">
                第{gameState?.current_period ?? 1}ピリオド
                {isPractice ? ' ・ 🧪 練習問題スタンバイ' : ''}
              </p>
              <h2 className="mt-2 text-xl font-black leading-snug text-white">
                次の問題をお待ちください...
              </h2>
              <p className="mt-3 text-xs leading-relaxed text-slate-400">
                {status === 'period_ranking' || status === 'overall_ranking'
                  ? 'ただいまスクリーンでランキングを発表中です！'
                  : '問題がスタートすると、画面いっぱいに A・B・C・D のボタンが表示されます。'}
              </p>

              <div className="mt-6 grid grid-cols-4 gap-2 opacity-25">
                {CHOICES.map((c) => (
                  <div
                    key={c}
                    className={`rounded-xl py-2.5 text-center font-display text-lg font-black text-white ${CHOICE_META[c].badgeBg}`}
                  >
                    {c}
                  </div>
                ))}
              </div>
              <p className="mt-2 text-[11px] font-bold text-slate-500">
                待機中（ボタンは無効です）
              </p>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
