import { useEffect, useMemo, useState } from 'react'
import {
  Award,
  CheckCircle2,
  Database,
  ExternalLink,
  FastForward,
  Film,
  ListPlus,
  Pause,
  PauseCircle,
  Play,
  QrCode,
  RotateCcw,
  SkipBack,
  Sparkles,
  Trophy,
  Volume2,
  VolumeX,
} from 'lucide-react'
import {
  advanceToNextPeriod,
  closeThinkingToClosed,
  loadQuestionToStage,
  openAnswerCheck,
  prepareNextQuestion,
  resetQuizAll,
  revealCorrectChoice,
  sendVideoControl,
  setRankingStatus,
  setRevealedRank,
  setWaitingState,
  startThinkingTime,
  startVideoIntroPhase,
  updateEventSettings,
} from '../lib/quizService'
import { CHOICE_META, CHOICES, computeChoiceStats, computeRankings } from '../lib/ranking'
import { soundEngine } from '../lib/soundEngine'
import {
  clearRuntimeSupabaseConfig,
  formatSupabaseError,
  isRuntimeConfigUsed,
  isSupabaseConfigured,
  saveRuntimeSupabaseConfig,
  testSupabaseConnection,
} from '../lib/supabase'
import type { Answer, Choice, GameState, Participant, Question, VideoAction } from '../types/quiz'
import { QuestionManagerModal } from './QuestionManagerModal'

interface HostControlPanelProps {
  gameState: GameState
  questions: Question[]
  participants: Participant[]
  answers: Answer[]
  showQrOnWaiting: boolean
  onToggleQrOnWaiting: () => void
  muted: boolean
  onToggleMuted: () => void
  onLocalVideoControl?: (action: VideoAction) => void
  onQuestionsChanged?: () => void
  onResetCompleted?: () => void
  compact?: boolean
}

const DURATION_PRESETS = [5, 10, 15, 20, 30]

export function HostControlPanel({
  gameState,
  questions,
  participants,
  answers,
  showQrOnWaiting,
  onToggleQrOnWaiting,
  muted,
  onToggleMuted,
  onLocalVideoControl,
  onQuestionsChanged,
  onResetCompleted,
  compact = false,
}: HostControlPanelProps) {
  const [durationSec, setDurationSec] = useState(gameState.thinking_duration_sec)
  const [questionNumberInput, setQuestionNumberInput] = useState(
    String(gameState.current_question_number),
  )
  const [isPracticeMode, setIsPracticeMode] = useState(Boolean(gameState.is_practice))
  const [questionTitle, setQuestionTitle] = useState(gameState.question_title)
  const [isTitleManuallyEdited, setIsTitleManuallyEdited] = useState(false)
  const [eventTitleInput, setEventTitleInput] = useState(gameState.event_title)
  const [busy, setBusy] = useState(false)
  const [confirmResetStep, setConfirmResetStep] = useState<'none' | 'answers' | 'all'>('none')
  const [statusError, setStatusError] = useState<string | null>(null)
  const [infoMessage, setInfoMessage] = useState<string | null>(null)
  const [managerOpen, setManagerOpen] = useState(false)

  // Supabase 接続設定フォーム（未接続時のみ）
  const [sbUrl, setSbUrl] = useState('')
  const [sbAnonKey, setSbAnonKey] = useState('')
  const [connectingSupabase, setConnectingSupabase] = useState(false)
  const [supabaseConnectError, setSupabaseConnectError] = useState<string | null>(null)

  const parsedQuestionNumber = useMemo(() => {
    const n = Number(questionNumberInput)
    return Number.isFinite(n) && n >= 1 ? Math.round(n) : 1
  }, [questionNumberInput])

  useEffect(() => {
    setDurationSec(gameState.thinking_duration_sec)
    setQuestionNumberInput(String(gameState.current_question_number))
    setIsPracticeMode(Boolean(gameState.is_practice))
    setQuestionTitle(gameState.question_title)
    setIsTitleManuallyEdited(false)
    setEventTitleInput(gameState.event_title)
  }, [
    gameState.current_question_number,
    gameState.event_title,
    gameState.is_practice,
    gameState.question_title,
    gameState.thinking_duration_sec,
  ])

  const practiceQuestionsInPeriod = useMemo(
    () =>
      questions
        .filter(
          (q) =>
            Number(q.period) === Number(gameState.current_period) &&
            Boolean(q.is_practice),
        )
        .sort((a, b) => a.question_number - b.question_number),
    [gameState.current_period, questions],
  )

  const matchedPresetQuestion = useMemo(
    () =>
      questions.find(
        (q) =>
          Number(q.period) === Number(gameState.current_period) &&
          Boolean(q.is_practice) === isPracticeMode &&
          Number(q.question_number) === parsedQuestionNumber,
      ) ?? null,
    [gameState.current_period, isPracticeMode, parsedQuestionNumber, questions],
  )

  const currentQuestionAnswers = useMemo(
    () => answers.filter((a) => a.question_id === gameState.question_id),
    [answers, gameState.question_id],
  )
  const currentAnswersCount = currentQuestionAnswers.length
  const currentChoiceStats = useMemo(
    () => computeChoiceStats(currentQuestionAnswers),
    [currentQuestionAnswers],
  )

  const activeRankings = useMemo(() => {
    if (gameState.status !== 'period_ranking' && gameState.status !== 'overall_ranking') {
      return []
    }
    return gameState.status === 'overall_ranking'
      ? computeRankings(participants, answers)
      : computeRankings(participants, answers, gameState.current_period)
  }, [answers, gameState.current_period, gameState.status, participants])

  const topRankCounts = useMemo(
    () => ({
      3: activeRankings.filter((r) => r.rank === 3).length,
      2: activeRankings.filter((r) => r.rank === 2).length,
      1: activeRankings.filter((r) => r.rank === 1).length,
    }),
    [activeRankings],
  )

  const revealedTopRank =
    typeof gameState.revealed_rank === 'number' && Number.isFinite(gameState.revealed_rank)
      ? gameState.revealed_rank
      : 11

  const runAction = async (fn: () => Promise<unknown>) => {
    if (busy) return
    soundEngine.unlock()
    setBusy(true)
    setStatusError(null)
    try {
      await fn()
    } catch (err) {
      setStatusError(formatSupabaseError(err))
    } finally {
      setBusy(false)
    }
  }

  const handlePrepareNext = () => {
    void runAction(async () => {
      const { gameState: next, loadedQuestion } = await prepareNextQuestion()
      const label = next.is_practice
        ? `練習${next.current_question_number}`
        : `Q${next.current_question_number}`
      if (loadedQuestion) {
        setInfoMessage(
          `P${next.current_period}-${label} の登録問題を自動読込しました`,
        )
      } else {
        setInfoMessage(
          `P${next.current_period}-${label} に移動しました（登録問題なし・フリー出題）`,
        )
      }
    })
  }

  const handleLoadPracticeQuestion = (qNumber: number) => {
    void runAction(async () => {
      const { gameState: next, loadedQuestion } = await loadQuestionToStage({
        period: Number(gameState.current_period),
        questionNumber: qNumber,
        isPractice: true,
      })
      setIsTitleManuallyEdited(false)
      if (loadedQuestion) {
        setInfoMessage(
          `P${next.current_period}-練習${next.current_question_number}「${loadedQuestion.title}」を準備しました（スコア対象外）`,
        )
      } else {
        setInfoMessage(
          `P${next.current_period}-練習${next.current_question_number} の登録問題が見つかりません`,
        )
      }
    })
  }

  const handleTogglePracticeMode = (nextPractice: boolean) => {
    setIsPracticeMode(nextPractice)
    const nextNum = nextPractice ? 1 : parsedQuestionNumber
    if (nextPractice) {
      setQuestionNumberInput('1')
    }
    const nextPreset = questions.find(
      (q) =>
        Number(q.period) === Number(gameState.current_period) &&
        Boolean(q.is_practice) === nextPractice &&
        Number(q.question_number) === nextNum,
    )
    if (!isTitleManuallyEdited) {
      setQuestionTitle(nextPreset ? nextPreset.title : '')
    }
  }

  const handleQuestionNumberInputChange = (rawValue: string) => {
    setQuestionNumberInput(rawValue)
    const parsed = Number(rawValue)
    if (!Number.isFinite(parsed) || parsed < 1) return
    const safe = Math.round(parsed)
    const nextPreset = questions.find(
      (q) =>
        Number(q.period) === Number(gameState.current_period) &&
        Boolean(q.is_practice) === isPracticeMode &&
        Number(q.question_number) === safe,
    )
    if (!isTitleManuallyEdited) {
      setQuestionTitle(nextPreset ? nextPreset.title : '')
    }
  }

  const handleLoadSpecific = () => {
    void runAction(async () => {
      const { gameState: next, loadedQuestion } = await loadQuestionToStage({
        period: Number(gameState.current_period),
        questionNumber: parsedQuestionNumber,
        isPractice: isPracticeMode,
      })
      setIsTitleManuallyEdited(false)
      const label = next.is_practice
        ? `練習${next.current_question_number}`
        : `Q${next.current_question_number}`
      if (loadedQuestion) {
        setInfoMessage(
          `P${next.current_period}-${label}「${loadedQuestion.title}」を読み込みました`,
        )
      } else {
        console.info(
          `[Quiz] P${next.current_period}-${label} には登録済み問題がありません。`,
        )
        setInfoMessage(
          `P${next.current_period}-${label} には登録問題がありません`,
        )
      }
    })
  }

  const handleStartThinking = () => {
    const manualOverrideTitle = isTitleManuallyEdited ? questionTitle.trim() : ''
    void runAction(async () => {
      const { gameState: next, loadedQuestion, lookupFailed } = await startThinkingTime({
        durationSec,
        period: Number(gameState.current_period),
        questionNumber: parsedQuestionNumber,
        isPractice: isPracticeMode,
        questionTitle:
          manualOverrideTitle || (!matchedPresetQuestion ? questionTitle.trim() : ''),
        fallbackPreset: matchedPresetQuestion,
      })
      setIsTitleManuallyEdited(false)
      const label = next.is_practice
        ? `練習${next.current_question_number}`
        : `Q${next.current_question_number}`

      if (loadedQuestion) {
        setInfoMessage(
          `P${next.current_period}-${label}「${loadedQuestion.title}」を読み込んで開始しました`,
        )
      } else {
        console.info(
          `[Quiz] P${next.current_period}-${label} の登録問題が見つかりませんでした（自由出題で開始）。`,
        )
        setInfoMessage(
          lookupFailed
            ? `P${next.current_period}-${label} の取得に失敗したため自由出題で開始しました`
            : `P${next.current_period}-${label} に登録問題が見つかりませんでした（自由出題で開始）`,
        )
      }
    })
  }

  const handleStartVideoIntro = () => {
    void runAction(async () => {
      const { gameState: next, loadedQuestion } = await startVideoIntroPhase({
        period: Number(gameState.current_period),
        questionNumber: parsedQuestionNumber,
        isPractice: isPracticeMode,
        fallbackPreset: matchedPresetQuestion,
      })
      setIsTitleManuallyEdited(false)
      const label = next.is_practice
        ? `練習${next.current_question_number}`
        : `Q${next.current_question_number}`
      if (loadedQuestion?.media_url) {
        setInfoMessage(
          `P${next.current_period}-${label} の出題映像を /screen で再生開始しました（問題文・選択肢は非表示）`,
        )
      } else {
        setInfoMessage(
          `P${next.current_period}-${label} の映像導入フェーズに切り替えました`,
        )
      }
    })
  }

  const handleVideoRemote = (action: VideoAction) => {
    soundEngine.unlock()
    if (
      action === 'play' &&
      gameState.status === 'waiting' &&
      gameState.question_type === 'video'
    ) {
      handleStartVideoIntro()
      return
    }
    onLocalVideoControl?.(action)
    void sendVideoControl(action)
  }

  const handleConnectSupabase = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!sbUrl.trim() || !sbAnonKey.trim() || connectingSupabase) return
    setConnectingSupabase(true)
    setSupabaseConnectError(null)
    try {
      const check = await testSupabaseConnection(sbUrl, sbAnonKey)
      if (!check.ok) {
        setSupabaseConnectError(check.reason)
        return
      }
      saveRuntimeSupabaseConfig(sbUrl, sbAnonKey)
      window.location.reload()
    } finally {
      setConnectingSupabase(false)
    }
  }

  const presetChoiceText = gameState.preset_correct_answer
    ? {
        A: gameState.choice_a,
        B: gameState.choice_b,
        C: gameState.choice_c,
        D: gameState.choice_d,
      }[gameState.preset_correct_answer]
    : ''

  return (
    <>
      <div className={`flex flex-col gap-3.5 text-white ${compact ? 'text-xs' : 'text-sm'}`}>
        {/* Supabase 未接続時の接続パネル */}
        {!isSupabaseConfigured && (
          <form
            onSubmit={(e) => void handleConnectSupabase(e)}
            className="space-y-2 rounded-2xl border border-rose-500/60 bg-rose-950/60 p-3.5"
          >
            <div className="flex items-center gap-1.5 text-xs font-black text-rose-200">
              <Database className="h-4 w-4 text-rose-300" />
              Supabase 未接続（現在 DEMO SYNC）
            </div>
            <p className="text-[11px] leading-relaxed text-rose-100/80">
              事前に Supabase の SQL Editor で `supabase/schema.sql` を実行し、Project URL と Anon Key を入力してください。
            </p>
            <input
              type="url"
              required
              placeholder="https://xxxx.supabase.co"
              value={sbUrl}
              onChange={(e) => setSbUrl(e.target.value)}
              className="w-full rounded-lg border border-rose-400/40 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-amber-400"
            />
            <input
              type="text"
              required
              placeholder="Anon public key (eyJ...)"
              value={sbAnonKey}
              onChange={(e) => setSbAnonKey(e.target.value)}
              className="w-full rounded-lg border border-rose-400/40 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-amber-400"
            />
            {supabaseConnectError && (
              <div className="rounded-lg border border-amber-400/50 bg-black/50 p-2 text-[11px] leading-relaxed font-bold text-amber-200">
                {supabaseConnectError}
              </div>
            )}
            <button
              type="submit"
              disabled={connectingSupabase}
              className="w-full cursor-pointer rounded-lg bg-amber-400 py-1.5 text-xs font-black text-slate-950 hover:brightness-110 disabled:opacity-60"
            >
              {connectingSupabase ? '接続テスト中...' : '接続テストして Supabase に切り替え'}
            </button>
          </form>
        )}

        {/* ステータス＆問題リスト管理ボタン */}
        <div className="rounded-2xl border border-amber-400/30 bg-slate-900/90 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-[11px] font-bold tracking-wider text-amber-300">
                運営コントロール
              </p>
              <p className="mt-0.5 text-xs font-black text-white">
                第{gameState.current_period}ピリオド /{' '}
                {gameState.is_practice
                  ? `🧪 練習${gameState.current_question_number}`
                  : `第${gameState.current_question_number}問`}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onToggleMuted}
                className={`flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-bold transition ${
                  muted
                    ? 'border-slate-700 bg-slate-800 text-slate-400'
                    : 'border-cyan-400/50 bg-cyan-500/15 text-cyan-300'
                }`}
              >
                {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                {muted ? '消音' : '効果音'}
              </button>
              <button
                type="button"
                onClick={onToggleQrOnWaiting}
                title="待機画面のQRコード表示切替"
                className={`flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-bold transition ${
                  showQrOnWaiting
                    ? 'border-amber-400/50 bg-amber-500/15 text-amber-300'
                    : 'border-slate-700 bg-slate-800 text-slate-400'
                }`}
              >
                <QrCode className="h-3.5 w-3.5" />
                QR
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setManagerOpen(true)}
            className="mt-3 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-amber-400/60 bg-gradient-to-r from-amber-500/20 to-yellow-500/15 py-2.5 text-xs font-black text-amber-200 transition hover:border-amber-300 hover:bg-amber-500/30"
          >
            <ListPlus className="h-4 w-4 text-amber-300" />
            問題リスト管理（登録済み {questions.length}問）
          </button>

          <div className="mt-2.5 flex flex-wrap gap-1.5">
            <a
              href="/screen"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] font-bold text-cyan-300 hover:border-cyan-400/50"
            >
              <ExternalLink className="h-3 w-3" />
              投影専用タブ
            </a>
            <a
              href="/admin"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] font-bold text-amber-300 hover:border-amber-400/50"
            >
              <ExternalLink className="h-3 w-3" />
              操作専用タブ
            </a>
            <a
              href="/"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] font-bold text-slate-300 hover:border-slate-500"
            >
              <ExternalLink className="h-3 w-3" />
              参加者画面
            </a>
          </div>
        </div>

        {statusError && (
          <div className="rounded-xl border border-rose-500/50 bg-rose-950/70 px-3 py-2 text-xs font-bold text-rose-200">
            {statusError}
          </div>
        )}
        {infoMessage && (
          <div className="rounded-xl border border-cyan-500/40 bg-cyan-950/60 px-3 py-2 text-[11px] font-bold text-cyan-200">
            {infoMessage}
          </div>
        )}

        {/* 1. 待機画面・次の問題準備 */}
        <div className="rounded-2xl border border-slate-700/90 bg-slate-900/85 p-3.5">
          <p className="mb-2 text-[11px] font-black tracking-wider text-slate-400">
            1. 待機画面・問題自動読込
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void runAction(() => setWaitingState())}
              className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border py-2.5 text-xs font-black transition ${
                gameState.status === 'waiting'
                  ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                  : 'border-slate-700 bg-slate-800 text-white hover:border-cyan-400/50'
              }`}
            >
              <PauseCircle className="h-4 w-4" />
              待機中へ
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handlePrepareNext}
              className="flex cursor-pointer items-center justify-center gap-1 rounded-xl border border-amber-400/60 bg-amber-500/20 py-2.5 text-xs font-black text-amber-200 transition hover:bg-amber-500/30"
            >
              {gameState.is_practice ? '本番 第1問へ進む' : '次の問題準備 (+1)'}
            </button>
          </div>
          {practiceQuestionsInPeriod.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {practiceQuestionsInPeriod.map((pq) => (
                <button
                  key={pq.id}
                  type="button"
                  disabled={busy}
                  onClick={() => handleLoadPracticeQuestion(pq.question_number)}
                  className="flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-xl border border-fuchsia-400/50 bg-fuchsia-500/20 px-2.5 py-2 text-[11px] font-black text-fuchsia-200 transition hover:bg-fuchsia-500/35"
                >
                  🧪 練習{pq.question_number}を準備
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void runAction(() => setWaitingState({ clearLoadedQuestion: true }))}
            className="mt-2 w-full cursor-pointer rounded-lg border border-slate-800 bg-slate-950/80 py-1.5 text-[11px] font-bold text-slate-400 hover:border-slate-600 hover:text-slate-200"
          >
            QR・参加者名札のスタンバイ表示に戻す
          </button>
        </div>

        {/* 動画リモート操作パネル（動画問題読込中のみ表示） */}
        {gameState.media_type === 'video' && gameState.media_url && (
          <div className="rounded-2xl border border-rose-400/50 bg-rose-950/35 p-3.5">
            <div className="mb-2 flex items-center gap-1.5 text-[11px] font-black tracking-wider text-rose-200">
              <Film className="h-4 w-4 text-rose-300" />
              動画リモート操作（プロジェクター音声付き）
            </div>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => handleVideoRemote('play')}
                className="flex cursor-pointer items-center justify-center gap-1 rounded-xl bg-emerald-500 py-2 text-xs font-black text-slate-950 hover:brightness-110"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                再生
              </button>
              <button
                type="button"
                onClick={() => handleVideoRemote('pause')}
                className="flex cursor-pointer items-center justify-center gap-1 rounded-xl border border-slate-600 bg-slate-800 py-2 text-xs font-black text-white hover:bg-slate-700"
              >
                <Pause className="h-3.5 w-3.5" />
                一時停止
              </button>
              <button
                type="button"
                onClick={() => handleVideoRemote('restart')}
                className="flex cursor-pointer items-center justify-center gap-1 rounded-xl border border-cyan-400/50 bg-cyan-500/20 py-2 text-xs font-black text-cyan-200 hover:bg-cyan-500/30"
              >
                <SkipBack className="h-3.5 w-3.5" />
                最初から
              </button>
            </div>
          </div>
        )}

        {/* 2. シンキングタイム */}
        <div className="rounded-2xl border border-cyan-400/40 bg-slate-900/90 p-3.5">
          <div className="mb-2 flex items-center justify-between">
            <p className="text-[11px] font-black tracking-wider text-cyan-300">
              2. シンキングタイム（出題開始）
            </p>
            <span className="font-mono-num text-xs font-black text-amber-300">
              回答: {currentAnswersCount}/{participants.length}人
            </span>
          </div>

          <div className="mb-2.5 grid grid-cols-2 gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1">
            <button
              type="button"
              onClick={() => handleTogglePracticeMode(false)}
              className={`cursor-pointer rounded-lg py-1.5 text-[11px] font-black transition ${
                !isPracticeMode
                  ? 'bg-amber-400 text-slate-950'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              本番問題（スコア加算）
            </button>
            <button
              type="button"
              onClick={() => handleTogglePracticeMode(true)}
              className={`cursor-pointer rounded-lg py-1.5 text-[11px] font-black transition ${
                isPracticeMode
                  ? 'bg-fuchsia-500 text-white shadow-[0_0_15px_rgba(217,70,239,0.4)]'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              🧪 練習問題（スコア対象外）
            </button>
          </div>

          <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
            {DURATION_PRESETS.map((sec) => (
              <button
                key={sec}
                type="button"
                onClick={() => setDurationSec(sec)}
                className={`cursor-pointer rounded-lg border px-2.5 py-1 font-mono-num text-xs font-bold transition ${
                  durationSec === sec
                    ? 'border-cyan-400 bg-cyan-500/25 text-cyan-200'
                    : 'border-slate-700 bg-slate-800 text-slate-300 hover:border-slate-500'
                }`}
              >
                {sec}秒
              </button>
            ))}
            <input
              type="number"
              min={3}
              max={120}
              value={durationSec}
              onChange={(e) => setDurationSec(Math.max(3, Math.min(120, Number(e.target.value) || 10)))}
              aria-label="制限時間（秒）"
              className="w-16 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-center font-mono-num text-xs font-bold text-white outline-none focus:border-cyan-400"
            />
          </div>

          <div className="mb-2.5 grid grid-cols-5 gap-2">
            <div className="col-span-2">
              <label className="mb-0.5 block text-[10px] text-slate-400">問題番号</label>
              <div className="flex gap-1">
                <input
                  type="number"
                  min={1}
                  value={questionNumberInput}
                  onChange={(e) => handleQuestionNumberInputChange(e.target.value)}
                  onBlur={() => setQuestionNumberInput(String(parsedQuestionNumber))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-center font-mono-num text-xs font-bold text-white outline-none focus:border-cyan-400"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleLoadSpecific}
                  className="shrink-0 cursor-pointer rounded-lg border border-slate-700 bg-slate-800 px-2 text-[11px] font-bold text-cyan-300 hover:border-cyan-400"
                >
                  読込
                </button>
              </div>
            </div>
            <div className="col-span-3">
              <label className="mb-0.5 block text-[10px] text-slate-400">
                問題文（任意・上書き可）
              </label>
              <input
                type="text"
                placeholder={
                  matchedPresetQuestion?.title
                    ? `登録済み: ${matchedPresetQuestion.title}`
                    : '例：代表の好きな食べ物は？'
                }
                value={questionTitle}
                onChange={(e) => {
                  const val = e.target.value
                  setQuestionTitle(val)
                  setIsTitleManuallyEdited(
                    val.trim().length > 0 &&
                      val !== (matchedPresetQuestion?.title ?? ''),
                  )
                }}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-cyan-400"
              />
            </div>
          </div>

          <div
            className={`mb-2.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-bold ${
              matchedPresetQuestion
                ? isPracticeMode
                  ? 'border-fuchsia-400/50 bg-fuchsia-950/50 text-fuchsia-200'
                  : 'border-emerald-400/40 bg-emerald-950/50 text-emerald-200'
                : 'border-slate-800 bg-slate-950/70 text-slate-400'
            }`}
          >
            {matchedPresetQuestion
              ? `📋 P${gameState.current_period}-${
                  isPracticeMode ? `練習${parsedQuestionNumber}` : `Q${parsedQuestionNumber}`
                }${matchedPresetQuestion.question_type === 'video' ? ' [🎬映像問題]' : ''} 登録済み問題を使用：「${matchedPresetQuestion.title}」`
              : `P${gameState.current_period}-${
                  isPracticeMode ? `練習${parsedQuestionNumber}` : `Q${parsedQuestionNumber}`
                } は問題リスト未登録（${isPracticeMode ? '自由練習出題' : '自由出題'}）`}
          </div>

          {(matchedPresetQuestion?.question_type === 'video' ||
            gameState.question_type === 'video') && (
            <button
              type="button"
              disabled={busy}
              onClick={handleStartVideoIntro}
              className={`mb-2.5 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border py-2.5 text-xs font-black transition ${
                gameState.status === 'video_intro'
                  ? 'border-indigo-300 bg-indigo-500/35 text-indigo-100 shadow-[0_0_20px_rgba(99,102,241,0.45)]'
                  : 'border-indigo-400/70 bg-indigo-600/80 text-white hover:bg-indigo-500'
              }`}
            >
              <Film className="h-4 w-4" />
              {gameState.status === 'video_intro'
                ? '🎬 /screen で映像再生中（問題文・選択肢は非表示）'
                : '🎬 先に映像だけを /screen で再生する'}
            </button>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={handleStartThinking}
            className={`flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl py-3 text-sm font-black shadow-[0_0_24px_rgba(0,229,255,0.4)] transition hover:brightness-110 active:scale-[0.98] ${
              isPracticeMode
                ? 'bg-gradient-to-r from-fuchsia-500 to-purple-600 text-white'
                : 'bg-gradient-to-r from-cyan-400 to-blue-600 text-slate-950'
            }`}
          >
            <Play className="h-4 w-4 fill-current" />
            {isPracticeMode
              ? `🧪 練習問題を開始！（${durationSec}秒・集計外）`
              : `シンキングタイム開始！（${durationSec}秒）`}
          </button>

          {/* 運営パネル内のみのリアルタイム集計モニター */}
          <div className="mt-2.5 grid grid-cols-4 gap-1.5 rounded-xl border border-slate-800 bg-slate-950/75 p-2 text-center">
            {currentChoiceStats.map((s) => (
              <div key={s.choice} className="rounded-lg bg-slate-900/90 py-1">
                <span className={`font-display text-xs font-black ${CHOICE_META[s.choice].textColor}`}>
                  {s.choice}
                </span>
                <span className="ml-1 font-mono-num text-xs font-bold text-white">
                  {s.count}
                </span>
              </div>
            ))}
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void runAction(() => closeThinkingToClosed())}
            className={`mt-2.5 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-black transition ${
              gameState.status === 'closed'
                ? 'border-rose-400 bg-rose-500/25 text-rose-200'
                : 'border-rose-500/60 bg-rose-600/70 text-white hover:bg-rose-500'
            }`}
          >
            <PauseCircle className="h-4 w-4" />
            回答締切（スクリーン集計は非公開）
          </button>
        </div>

        {/* 3. アンサーチェック・正解発表 */}
        <div className="rounded-2xl border border-amber-400/40 bg-slate-900/90 p-3.5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-[11px] font-black tracking-wider text-amber-300">
              3. アンサーチェック ＆ 正解発表
            </p>
            {gameState.preset_correct_answer ? (
              <span className="rounded-full border border-emerald-400/60 bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-black text-emerald-200">
                事前設定の正解：{gameState.preset_correct_answer}
              </span>
            ) : (
              <span className="rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] font-bold text-slate-400">
                正解：未設定（当日決定）
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void runAction(() => openAnswerCheck())}
            className={`mb-2.5 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border py-2.5 text-xs font-black transition ${
              gameState.status === 'answercheck' ||
              (gameState.status === 'answer_check' && !gameState.correct_choice)
                ? 'border-cyan-300 bg-cyan-500/25 text-cyan-100 shadow-[0_0_20px_rgba(0,229,255,0.3)]'
                : 'border-cyan-400/70 bg-cyan-600/80 text-white hover:bg-cyan-500'
            }`}
          >
            <CheckCircle2 className="h-4 w-4" />
            アンサーチェック（Answer Check）で分布公開
          </button>

          {gameState.preset_correct_answer && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                const target = gameState.preset_correct_answer!
                void runAction(() => revealCorrectChoice(gameState.question_id, target))
              }}
              className="mb-2.5 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-amber-400 via-yellow-300 to-amber-500 py-2.5 text-xs font-black text-slate-950 shadow-[0_0_20px_rgba(251,191,36,0.45)] transition hover:brightness-110"
            >
              <Sparkles className="h-4 w-4" />
              正解はこちら！（正解：{gameState.preset_correct_answer}
              {presetChoiceText ? `・${presetChoiceText}` : ''}）
            </button>
          )}

          <p className="mb-1.5 text-[11px] font-bold text-slate-300">
            手動・実演対決で「正解はこちら」を発表（枠が光ります）：
          </p>
          <div className="grid grid-cols-4 gap-2">
            {CHOICES.map((c: Choice) => {
              const isSelected =
                gameState.status === 'reveal' && gameState.correct_choice === c
              const isPreset = gameState.preset_correct_answer === c
              return (
                <button
                  key={c}
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void runAction(() => revealCorrectChoice(gameState.question_id, c))
                  }
                  className={`font-display relative cursor-pointer rounded-xl border-2 bg-gradient-to-br ${CHOICE_META[c].bgGradient} py-2.5 text-xl font-black text-white transition active:scale-95 ${
                    isSelected
                      ? 'border-amber-200 ring-2 ring-amber-300 shadow-[0_0_20px_rgba(251,191,36,0.8)]'
                      : isPreset
                        ? 'border-emerald-300 ring-1 ring-emerald-300/70'
                        : 'border-white/20 opacity-85 hover:opacity-100'
                  }`}
                >
                  {c}
                  {isPreset && (
                    <span className="absolute -top-1.5 -right-1.5 rounded-full bg-emerald-400 px-1.5 text-[9px] font-black text-slate-950">
                      予定
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </div>

        {/* 4 & 5. ランキング発表 */}
        <div className="rounded-2xl border border-amber-400/40 bg-slate-900/90 p-3.5">
          <p className="mb-2 text-[11px] font-black tracking-wider text-amber-300">
            4 & 5. ランキング発表（4位〜自動 → 3・2・1位手動）
          </p>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void runAction(() => setRankingStatus('period_ranking', 11))}
              className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border py-2.5 text-xs font-black transition ${
                gameState.status === 'period_ranking'
                  ? 'border-amber-400 bg-amber-500/25 text-amber-200'
                  : 'border-slate-700 bg-slate-800 text-white hover:border-amber-400/50'
              }`}
            >
              <Trophy className="h-4 w-4 text-amber-300" />
              ピリオド発表
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => void runAction(() => setRankingStatus('overall_ranking', 11))}
              className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border py-2.5 text-xs font-black transition ${
                gameState.status === 'overall_ranking'
                  ? 'border-cyan-400 bg-cyan-500/25 text-cyan-200'
                  : 'border-slate-700 bg-slate-800 text-white hover:border-cyan-400/50'
              }`}
            >
              <Award className="h-4 w-4 text-cyan-300" />
              総合発表
            </button>
          </div>

          {(gameState.status === 'period_ranking' || gameState.status === 'overall_ranking') && (
            <div className="mt-3 space-y-2 rounded-xl border border-slate-700/80 bg-slate-950/70 p-2.5">
              <div className="flex items-center justify-between text-[11px] font-bold">
                <span className="text-slate-300">TOP3 手動発表（順番操作）</span>
                <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] text-amber-300">
                  {revealedTopRank <= 1
                    ? '1位まで発表済み'
                    : revealedTopRank === 2
                      ? '2位まで発表済み'
                      : revealedTopRank === 3
                        ? '3位まで発表済み'
                        : 'TOP3 未発表'}
                </span>
              </div>

              <div className="space-y-1.5">
                <button
                  type="button"
                  disabled={busy || activeRankings.length === 0 || revealedTopRank <= 3}
                  onClick={() => void runAction(() => setRevealedRank(3))}
                  className={`flex w-full cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-xs font-black transition disabled:cursor-not-allowed ${
                    revealedTopRank <= 3
                      ? 'border-emerald-500/50 bg-emerald-950/60 text-emerald-300 opacity-85'
                      : 'border-amber-500/70 bg-gradient-to-r from-amber-700/60 to-amber-900/60 text-amber-100 hover:border-amber-300 disabled:opacity-45'
                  }`}
                >
                  <span>
                    {revealedTopRank <= 3
                      ? '✓ 3位を表示（発表済み）'
                      : '🥉 3位を表示'}
                  </span>
                  <span className="text-[10px] font-bold opacity-80">
                    {topRankCounts[3] > 0 ? `${topRankCounts[3]}名` : '該当0名'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={busy || activeRankings.length === 0 || revealedTopRank !== 3}
                  onClick={() => void runAction(() => setRevealedRank(2))}
                  className={`flex w-full cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-xs font-black transition disabled:cursor-not-allowed ${
                    revealedTopRank <= 2
                      ? 'border-emerald-500/50 bg-emerald-950/60 text-emerald-300 opacity-85'
                      : revealedTopRank === 3
                        ? 'border-slate-300/80 bg-gradient-to-r from-slate-600/70 to-slate-800/80 text-white hover:border-white'
                        : 'border-slate-800 bg-slate-900/60 text-slate-500 opacity-60'
                  }`}
                >
                  <span>
                    {revealedTopRank <= 2
                      ? '✓ 2位を表示（発表済み）'
                      : revealedTopRank > 3
                        ? '🔒 2位を表示（3位のあと）'
                        : '🥈 2位を表示'}
                  </span>
                  <span className="text-[10px] font-bold opacity-80">
                    {topRankCounts[2] > 0 ? `${topRankCounts[2]}名` : '該当0名'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={busy || activeRankings.length === 0 || revealedTopRank !== 2}
                  onClick={() => void runAction(() => setRevealedRank(1))}
                  className={`flex w-full cursor-pointer items-center justify-between rounded-xl border px-3 py-2.5 text-xs font-black transition disabled:cursor-not-allowed ${
                    revealedTopRank <= 1
                      ? 'border-emerald-500/50 bg-emerald-950/60 text-emerald-300 opacity-85'
                      : revealedTopRank === 2
                        ? 'border-amber-300 bg-gradient-to-r from-amber-400 via-yellow-300 to-amber-500 text-slate-950 shadow-[0_0_20px_rgba(251,191,36,0.45)]'
                        : 'border-slate-800 bg-slate-900/60 text-slate-500 opacity-60'
                  }`}
                >
                  <span>
                    {revealedTopRank <= 1
                      ? '✓ 1位を表示（発表済み）'
                      : revealedTopRank > 2
                        ? '🔒 1位を表示（2位のあと）'
                        : '🥇 1位を表示（チャンピオン）'}
                  </span>
                  <span className="text-[10px] font-bold opacity-80">
                    {topRankCounts[1] > 0 ? `${topRankCounts[1]}名` : '該当0名'}
                  </span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void runAction(() => setRevealedRank(revealedTopRank === 11 ? 10 : 11))
                  }
                  className="flex cursor-pointer items-center justify-center gap-1 rounded-lg border border-amber-400/40 bg-slate-800 py-1.5 text-[11px] font-bold text-amber-200 transition hover:border-amber-300 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <RotateCcw className="h-3 w-3" />
                  TOP3隠して再再生
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void runAction(() => setWaitingState())}
                  className="flex cursor-pointer items-center justify-center gap-1 rounded-lg border border-slate-700 bg-slate-800 py-1.5 text-[11px] font-bold text-slate-300 transition hover:border-slate-500 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <PauseCircle className="h-3 w-3" />
                  閉じて待機へ
                </button>
              </div>
            </div>
          )}
        </div>

        {/* 6. 次のピリオドへ */}
        <div className="rounded-2xl border border-emerald-500/40 bg-slate-900/90 p-3.5">
          <p className="mb-2 text-[11px] font-black tracking-wider text-emerald-300">
            6. ピリオド切替
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void runAction(async () => {
                await advanceToNextPeriod()
                setInfoMessage(
                  `第${gameState.current_period + 1}ピリオドへ切り替えました（スタンバイ画面）`,
                )
              })
            }
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-emerald-400/60 bg-emerald-600/80 py-2.5 text-xs font-black text-white transition hover:bg-emerald-500"
          >
            <FastForward className="h-4 w-4" />
            第{gameState.current_period + 1}ピリオドへ（ピリオド成績リセット）
          </button>
          <p className="mt-1.5 text-[10px] text-slate-400">
            ※ ピリオド成績を0に戻してスタンバイ画面へ戻します（第1問は開始時に自動読込されます）
          </p>
        </div>

        {/* イベント設定＆リハーサル後リセット */}
        <div className="rounded-2xl border border-slate-800 bg-slate-950/75 p-3.5">
          <p className="mb-2 text-[11px] font-bold text-slate-400">イベント設定・リセット</p>
          {statusError && (
            <div className="mb-2.5 rounded-lg border border-rose-500/60 bg-rose-950/80 px-2.5 py-2 text-[11px] font-bold text-rose-200">
              {statusError}
            </div>
          )}
          <div className="mb-3 flex gap-1.5">
            <input
              type="text"
              value={eventTitleInput}
              onChange={(e) => setEventTitleInput(e.target.value)}
              className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white outline-none focus:border-amber-400"
              placeholder="イベントタイトル"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void runAction(() => updateEventSettings({ event_title: eventTitleInput }))
              }
              className="cursor-pointer rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-bold text-amber-300 hover:border-amber-400/50"
            >
              更新
            </button>
          </div>

          {confirmResetStep === 'none' ? (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setConfirmResetStep('answers')}
                className="flex cursor-pointer items-center justify-center gap-1 rounded-lg border border-slate-700 bg-slate-900 py-1.5 text-[11px] font-bold text-slate-300 hover:border-rose-400/50"
              >
                <RotateCcw className="h-3 w-3" />
                回答のみリセット
              </button>
              <button
                type="button"
                onClick={() => setConfirmResetStep('all')}
                className="flex cursor-pointer items-center justify-center gap-1 rounded-lg border border-rose-500/40 bg-rose-950/50 py-1.5 text-[11px] font-bold text-rose-300 hover:bg-rose-900/60"
              >
                <RotateCcw className="h-3 w-3" />
                完全リセット
              </button>
            </div>
          ) : (
            <div className="space-y-2 rounded-xl border border-rose-500/60 bg-rose-950/70 p-2.5">
              <p className="text-[11px] font-bold text-rose-200">
                {confirmResetStep === 'all'
                  ? '参加者と回答データを全て削除しますか？（問題リストは保持）'
                  : '全回答データを削除し第1ピリオドへ戻しますか？（問題リストは保持）'}
              </p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    const clearAll = confirmResetStep === 'all'
                    setConfirmResetStep('none')
                    void runAction(async () => {
                      await resetQuizAll(clearAll)
                      onResetCompleted?.()
                      setInfoMessage(
                        clearAll
                          ? '参加者と回答データを完全リセットしました'
                          : '全回答データをリセットしました',
                      )
                    })
                  }}
                  className="cursor-pointer rounded-lg bg-rose-600 py-1.5 text-xs font-black text-white"
                >
                  実行する
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmResetStep('none')}
                  className="cursor-pointer rounded-lg bg-slate-800 py-1.5 text-xs font-bold text-slate-300"
                >
                  キャンセル
                </button>
              </div>
            </div>
          )}

          {isRuntimeConfigUsed && (
            <button
              type="button"
              onClick={() => {
                clearRuntimeSupabaseConfig()
                window.location.reload()
              }}
              className="mt-2.5 w-full cursor-pointer rounded-lg border border-slate-800 py-1 text-[10px] font-bold text-slate-500 hover:text-slate-300"
            >
              ブラウザ保存のSupabase接続情報をクリア
            </button>
          )}
        </div>
      </div>

      <QuestionManagerModal
        open={managerOpen}
        onClose={() => setManagerOpen(false)}
        questions={questions}
        currentPeriod={gameState.current_period}
        onQuestionsChanged={onQuestionsChanged}
        onQuestionLoaded={() =>
          setInfoMessage('選択した問題をステージに読み込みました')
        }
      />
    </>
  )
}
