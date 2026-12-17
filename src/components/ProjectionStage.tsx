import { useEffect, useMemo, useRef, useState } from 'react'
import confetti from 'canvas-confetti'
import { QRCodeSVG } from 'qrcode.react'
import {
  Award,
  CheckCircle2,
  Crown,
  Flame,
  QrCode,
  Radio,
  Sparkles,
  Timer,
  Trophy,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react'
import {
  CHOICE_META,
  CHOICES,
  computeChoiceStats,
  computeRankings,
  formatTimeMs,
} from '../lib/ranking'
import { soundEngine } from '../lib/soundEngine'
import { isSupabaseConfigured } from '../lib/supabase'
import type { Answer, Choice, GameState, Participant, VideoAction } from '../types/quiz'

/** ランキング順次表示のアニメーション間隔（ミリ秒） */
const RANK_REVEAL_INTERVAL_MS = 220
const RANK_REVEAL_INITIAL_DELAY_MS = 250
const TOP_HIDDEN_RANK_LIMIT = 3

interface ProjectionStageProps {
  gameState: GameState
  participants: Participant[]
  answers: Answer[]
  showQrOnWaiting?: boolean
  autoCloseOnZero?: boolean
  onAutoCloseThinking?: () => void
  onSelectCorrectChoice?: (choice: Choice) => void
  enableAudio?: boolean
  clockOffsetMs?: number
  videoSignal?: { action: VideoAction; seq: number } | null
}

function getChoiceText(gameState: GameState, choice: Choice): string {
  switch (choice) {
    case 'A':
      return gameState.choice_a
    case 'B':
      return gameState.choice_b
    case 'C':
      return gameState.choice_c
    case 'D':
      return gameState.choice_d
  }
}

export function ProjectionStage({
  gameState,
  participants,
  answers,
  showQrOnWaiting = true,
  autoCloseOnZero = false,
  onAutoCloseThinking,
  onSelectCorrectChoice,
  enableAudio = true,
  clockOffsetMs = 0,
  videoSignal = null,
}: ProjectionStageProps) {
  const [remainingMs, setRemainingMs] = useState<number>(
    gameState.thinking_duration_sec * 1000,
  )
  const [videoNeedsUserGesture, setVideoNeedsUserGesture] = useState(false)
  const [introVideoMuted, setIntroVideoMuted] = useState(!enableAudio)
  const [revealVideoMuted, setRevealVideoMuted] = useState(!enableAudio)
  const [revealedRankCount, setRevealedRankCount] = useState(0)
  const [rankingReplayNonce, setRankingReplayNonce] = useState(0)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const introVideoRef = useRef<HTMLVideoElement | null>(null)
  const revealVideoRef = useRef<HTMLVideoElement | null>(null)
  const lastSecondRef = useRef<number | null>(null)
  const autoClosedQuestionRef = useRef<string | null>(null)
  const prevStatusRef = useRef<string>(gameState.status)
  const prevCorrectRef = useRef<Choice | null>(gameState.correct_choice)
  const prevRevealedRankForResetRef = useRef<number>(gameState.revealed_rank)
  const prevStatusForResetRef = useRef<string>(gameState.status)
  const prevTopRevealSoundRef = useRef<number>(gameState.revealed_rank)

  const enableAudioRef = useRef(enableAudio)
  enableAudioRef.current = enableAudio
  const autoCloseOnZeroRef = useRef(autoCloseOnZero)
  autoCloseOnZeroRef.current = autoCloseOnZero
  const onAutoCloseThinkingRef = useRef(onAutoCloseThinking)
  onAutoCloseThinkingRef.current = onAutoCloseThinking

  const joinUrl = useMemo(() => {
    if (typeof window === 'undefined') return ''
    return `${window.location.origin}/`
  }, [])

  const currentQuestionAnswers = useMemo(
    () => answers.filter((a) => a.question_id === gameState.question_id),
    [answers, gameState.question_id],
  )

  const choiceStats = useMemo(
    () => computeChoiceStats(currentQuestionAnswers),
    [currentQuestionAnswers],
  )

  const activeAllRankings = useMemo(
    () =>
      gameState.status === 'overall_ranking'
        ? computeRankings(participants, answers)
        : computeRankings(participants, answers, gameState.current_period),
    [answers, gameState.current_period, gameState.status, participants],
  )

  const fourthAndBelowRankings = useMemo(
    () => activeAllRankings.filter((entry) => entry.rank > TOP_HIDDEN_RANK_LIMIT),
    [activeAllRankings],
  )

  const visibleFourthAndBelowRankings = useMemo(() => {
    const total = fourthAndBelowRankings.length
    if (total === 0 || revealedRankCount <= 0) return []
    return fourthAndBelowRankings.slice(Math.max(0, total - revealedRankCount))
  }, [fourthAndBelowRankings, revealedRankCount])

  const isRankingPhase =
    gameState.status === 'period_ranking' || gameState.status === 'overall_ranking'

  const revealedTopRank =
    typeof gameState.revealed_rank === 'number' && Number.isFinite(gameState.revealed_rank)
      ? gameState.revealed_rank
      : 11
  const revealedTopEntries = useMemo(
    () =>
      activeAllRankings.filter(
        (entry) => entry.rank <= TOP_HIDDEN_RANK_LIMIT && entry.rank >= revealedTopRank,
      ),
    [activeAllRankings, revealedTopRank],
  )

  // 同一ランキングフェーズ内でTOP3未開示(>3)へリセットされた場合のみ4位以下の順次表示をやり直す
  useEffect(() => {
    const prevRank = prevRevealedRankForResetRef.current
    const prevStatus = prevStatusForResetRef.current
    prevRevealedRankForResetRef.current = revealedTopRank
    prevStatusForResetRef.current = gameState.status
    if (
      isRankingPhase &&
      prevStatus === gameState.status &&
      prevRank !== revealedTopRank &&
      revealedTopRank > TOP_HIDDEN_RANK_LIMIT
    ) {
      setRankingReplayNonce((n) => n + 1)
    }
  }, [isRankingPhase, gameState.status, revealedTopRank])

  // ランキング発表フェーズ突入時に最下位→4位へ一定間隔で自動順次表示（3〜1位手動開示ではリセットしない）
  useEffect(() => {
    if (!isRankingPhase) {
      setRevealedRankCount(0)
      return
    }

    const total = fourthAndBelowRankings.length
    if (total === 0) {
      setRevealedRankCount(0)
      return
    }

    setRevealedRankCount(0)
    const timers: number[] = []

    for (let step = 1; step <= total; step++) {
      const delay = RANK_REVEAL_INITIAL_DELAY_MS + (step - 1) * RANK_REVEAL_INTERVAL_MS
      const timerId = window.setTimeout(() => {
        setRevealedRankCount(step)
        if (enableAudioRef.current) {
          soundEngine.playRankReveal(false)
        }
      }, delay)
      timers.push(timerId)
    }

    return () => {
      timers.forEach((id) => window.clearTimeout(id))
    }
  }, [
    isRankingPhase,
    gameState.status,
    gameState.current_period,
    fourthAndBelowRankings.length,
    rankingReplayNonce,
  ])

  // 3位・2位・1位が手動開示されたときの効果音＆チャンピオン紙吹雪演出
  useEffect(() => {
    const prev = prevTopRevealSoundRef.current
    const curr = revealedTopRank
    prevTopRevealSoundRef.current = curr

    if (!isRankingPhase || curr >= prev || curr > TOP_HIDDEN_RANK_LIMIT) {
      return
    }

    const isChampionReveal = curr === 1
    if (enableAudioRef.current) {
      soundEngine.playRankReveal(isChampionReveal)
    }

    if (isChampionReveal && activeAllRankings.some((e) => e.rank === 1)) {
      void confetti({
        particleCount: 130,
        spread: 110,
        origin: { y: 0.55 },
        colors: ['#ffd700', '#fbbf24', '#00e5ff', '#ffffff'],
      })
      const sideTimer = window.setTimeout(() => {
        void confetti({
          particleCount: 80,
          angle: 60,
          spread: 70,
          origin: { x: 0.1, y: 0.7 },
          colors: ['#ffd700', '#00e5ff', '#ffffff'],
        })
        void confetti({
          particleCount: 80,
          angle: 120,
          spread: 70,
          origin: { x: 0.9, y: 0.7 },
          colors: ['#ffd700', '#00e5ff', '#ffffff'],
        })
      }, 260)
      return () => window.clearTimeout(sideTimer)
    }
  }, [isRankingPhase, revealedTopRank, activeAllRankings])

  // リモート動画再生コントロール
  useEffect(() => {
    const targetVideo =
      gameState.status === 'video_intro' ? introVideoRef.current : videoRef.current
    if (!videoSignal || !targetVideo) return

    const playWithFallback = async () => {
      targetVideo.muted = !enableAudio
      try {
        await targetVideo.play()
        if (gameState.status === 'video_intro') {
          setIntroVideoMuted(!enableAudio)
        } else {
          setVideoNeedsUserGesture(false)
        }
      } catch {
        if (gameState.status === 'video_intro') {
          targetVideo.muted = true
          setIntroVideoMuted(true)
          try {
            await targetVideo.play()
          } catch {
            // ignore
          }
        } else {
          setVideoNeedsUserGesture(true)
        }
      }
    }

    if (videoSignal.action === 'play') {
      void playWithFallback()
    } else if (videoSignal.action === 'pause') {
      targetVideo.pause()
    } else if (videoSignal.action === 'restart') {
      targetVideo.currentTime = 0
      void playWithFallback()
    }
  }, [videoSignal, enableAudio, gameState.status])

  // 映像導入フェーズ（video_intro）の自動再生・リセット制御
  useEffect(() => {
    const introVideo = introVideoRef.current
    if (gameState.status !== 'video_intro' || !gameState.media_url) {
      if (introVideo) {
        introVideo.pause()
        introVideo.currentTime = 0
      }
      return
    }
    if (!introVideo) return
    introVideo.currentTime = 0

    const startIntroPlayback = async () => {
      const wantUnmuted = enableAudioRef.current
      introVideo.muted = !wantUnmuted
      try {
        await introVideo.play()
        setIntroVideoMuted(!wantUnmuted)
      } catch {
        introVideo.muted = true
        setIntroVideoMuted(true)
        try {
          await introVideo.play()
        } catch {
          // ignore if unmounted
        }
      }
    }

    void startIntroPlayback()
  }, [gameState.media_url, gameState.question_id, gameState.status])

  // 問題切替時に動画エラー状態をリセット
  useEffect(() => {
    setVideoNeedsUserGesture(false)
  }, [gameState.media_url, gameState.question_id])

  const isClosedPhase = gameState.status === 'closed'
  const isRevealPhase =
    gameState.status === 'reveal' ||
    (gameState.status === 'answer_check' && gameState.correct_choice !== null)
  const isAnswerCheckPhase =
    gameState.status === 'answercheck' ||
    (gameState.status === 'answer_check' && gameState.correct_choice === null)
  const showCorrectHighlight = isRevealPhase && gameState.correct_choice !== null

  const hasRevealMedia =
    isRevealPhase &&
    gameState.correct_choice !== null &&
    gameState.reveal_media_type !== 'none' &&
    Boolean(gameState.reveal_media_url)

  // 正解発表用メディア（動画）の自動再生・リセット制御
  useEffect(() => {
    const revealVideo = revealVideoRef.current
    if (
      !isRevealPhase ||
      !gameState.correct_choice ||
      gameState.reveal_media_type !== 'video' ||
      !gameState.reveal_media_url
    ) {
      if (revealVideo) {
        revealVideo.pause()
        revealVideo.currentTime = 0
      }
      return
    }

    // 出題用動画が再生中なら停止する
    if (videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause()
    }

    if (!revealVideo) return
    revealVideo.currentTime = 0

    const startRevealPlayback = async () => {
      const wantUnmuted = enableAudioRef.current
      revealVideo.muted = !wantUnmuted
      try {
        await revealVideo.play()
        setRevealVideoMuted(!wantUnmuted)
      } catch {
        // ブラウザの自動再生ポリシーで音声付きがブロックされた場合はミュートで確実に自動再生開始
        revealVideo.muted = true
        setRevealVideoMuted(true)
        try {
          await revealVideo.play()
        } catch {
          // ignore if element unmounted
        }
      }
    }

    void startRevealPlayback()
  }, [
    gameState.correct_choice,
    gameState.question_id,
    gameState.reveal_media_type,
    gameState.reveal_media_url,
    gameState.status,
  ])

  // ステータス遷移時の効果音 & 正解花火演出
  useEffect(() => {
    const prevStatus = prevStatusRef.current
    const prevCorrect = prevCorrectRef.current

    if (enableAudio) {
      if (gameState.status === 'thinking' && prevStatus !== 'thinking') {
        soundEngine.playQuestionStart()
      } else if (
        (gameState.status === 'closed' ||
          gameState.status === 'answercheck' ||
          gameState.status === 'answer_check') &&
        prevStatus === 'thinking'
      ) {
        soundEngine.playTimeUp()
      }

      if (gameState.correct_choice && gameState.correct_choice !== prevCorrect) {
        soundEngine.playCorrectReveal()
      }
    }

    if (gameState.correct_choice && gameState.correct_choice !== prevCorrect) {
      void confetti({
        particleCount: 55,
        spread: 75,
        origin: { y: 0.65 },
        colors: ['#fbbf24', '#00e5ff', '#ffffff', '#f59e0b'],
      })
    }

    prevStatusRef.current = gameState.status
    prevCorrectRef.current = gameState.correct_choice
  }, [enableAudio, gameState.correct_choice, gameState.status])

  // シンキングタイムのカウントダウン（開始タイムスタンプ基準・依存配列最小化）
  useEffect(() => {
    if (gameState.status !== 'thinking') {
      lastSecondRef.current = null
      return
    }

    lastSecondRef.current = null
    const durationSec = Math.max(1, Number(gameState.thinking_duration_sec) || 10)
    const durationMs = durationSec * 1000
    const startedAtMs = gameState.thinking_started_at
      ? new Date(gameState.thinking_started_at).getTime()
      : Date.now() + clockOffsetMs

    const tick = () => {
      const deviceNow = Date.now()
      const adjustedNow = deviceNow + clockOffsetMs
      const left = Math.max(0, startedAtMs + durationMs - adjustedNow)
      const secLeft = Math.max(0, Math.ceil(left / 1000))
      setRemainingMs(left)

      if (lastSecondRef.current !== secLeft) {
        lastSecondRef.current = secLeft
        console.log('[Quiz][Countdown] 残り秒数計算:', {
          path: typeof window !== 'undefined' ? window.location.pathname : '',
          received_started_at: gameState.thinking_started_at,
          device_now: deviceNow,
          clockOffsetMs,
          adjusted_now: adjustedNow,
          durationSec,
          remainingSec: secLeft,
        })
        if (enableAudioRef.current && secLeft > 0 && secLeft <= durationSec) {
          soundEngine.playTick(secLeft <= 3)
        }
      }

      if (
        left <= 0 &&
        autoCloseOnZeroRef.current &&
        onAutoCloseThinkingRef.current &&
        autoClosedQuestionRef.current !== gameState.question_id
      ) {
        autoClosedQuestionRef.current = gameState.question_id
        onAutoCloseThinkingRef.current()
      }
    }

    tick()
    const id = window.setInterval(tick, 100)
    return () => window.clearInterval(id)
  }, [
    clockOffsetMs,
    gameState.question_id,
    gameState.status,
    gameState.thinking_duration_sec,
    gameState.thinking_started_at,
  ])

  const participantCount = participants.length
  const answeredCount = currentQuestionAnswers.length
  const remainingSecFloat = (remainingMs / 1000).toFixed(1)
  const remainingSecCeil = Math.ceil(remainingMs / 1000)
  const isUrgent = remainingMs > 0 && remainingMs <= 3000
  const timerProgress =
    gameState.thinking_duration_sec > 0
      ? Math.max(0, Math.min(100, (remainingMs / (gameState.thinking_duration_sec * 1000)) * 100))
      : 0

  const isPeriodRanking = gameState.status === 'period_ranking'

  const hasLoadedQuestionContent =
    gameState.question_type !== 'video' &&
    Boolean(
      gameState.question_title ||
        gameState.choice_a ||
        gameState.choice_b ||
        gameState.choice_c ||
        gameState.choice_d ||
        (gameState.media_type !== 'none' && gameState.media_url),
    )

  const renderMediaBlock = (maxHeightClass = 'max-h-[40vh]') => {
    if (gameState.media_type === 'image' && gameState.media_url) {
      return (
        <div className="overflow-hidden rounded-2xl border-2 border-amber-400/40 bg-black/80 p-2 shadow-[0_0_40px_rgba(0,0,0,0.75)]">
          <img
            src={gameState.media_url}
            alt="問題メディア"
            className={`mx-auto ${maxHeightClass} w-auto rounded-xl object-contain`}
          />
        </div>
      )
    }

    if (gameState.media_type === 'video' && gameState.media_url) {
      return (
        <div className="relative overflow-hidden rounded-2xl border-2 border-cyan-400/50 bg-black p-2 shadow-[0_0_45px_rgba(0,229,255,0.2)]">
          <video
            ref={videoRef}
            src={gameState.media_url}
            controls
            playsInline
            muted={!enableAudio}
            className={`mx-auto ${maxHeightClass} w-full rounded-xl bg-black object-contain`}
          />
          {videoNeedsUserGesture && (
            <button
              type="button"
              onClick={() => {
                if (!videoRef.current) return
                videoRef.current.muted = false
                void videoRef.current.play().then(() => setVideoNeedsUserGesture(false))
              }}
              className="absolute inset-0 flex cursor-pointer flex-col items-center justify-center gap-2 bg-black/70 text-amber-200 backdrop-blur-xs"
            >
              <Volume2 className="h-12 w-12 animate-bounce text-amber-300" />
              <span className="rounded-full border border-amber-300 bg-amber-400 px-5 py-2 text-sm font-black text-slate-950">
                クリックして動画・音声を再生
              </span>
            </button>
          )}
        </div>
      )
    }

    return null
  }

  return (
    <div className="tv-studio-bg relative flex h-full min-h-screen flex-col overflow-hidden text-white">
      <div className="tv-grid-overlay pointer-events-none absolute inset-0 opacity-70" />

      {/* 上部TV番組ヘッダー */}
      <header className="relative z-10 flex flex-wrap items-center justify-between gap-3 border-b-2 border-amber-400/40 bg-slate-950/85 px-6 py-3.5 shadow-[0_6px_30px_rgba(0,0,0,0.65)] backdrop-blur">
        <div className="flex items-center gap-4">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-amber-300/60 bg-gradient-to-br from-amber-400 to-amber-600 text-slate-950 shadow-[0_0_20px_rgba(251,191,36,0.5)]">
            <Sparkles className="h-6 w-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-gold-gradient text-xl font-black tracking-wide sm:text-2xl">
                {gameState.event_title}
              </h1>
              {isSupabaseConfigured ? (
                <span className="rounded-full border border-emerald-400/50 bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-bold tracking-wider text-emerald-300">
                  SUPABASE LIVE
                </span>
              ) : (
                <span className="rounded-full border border-rose-400/50 bg-rose-500/15 px-2.5 py-0.5 text-[10px] font-bold tracking-wider text-rose-300">
                  DEMO SYNC
                </span>
              )}
            </div>
            <p className="font-display text-[11px] font-bold tracking-[0.25em] text-cyan-300/80">
              ALL-STAR QUIZ LIVE STUDIO
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {gameState.is_practice && (
            <div className="flex items-center gap-1.5 rounded-xl border-2 border-fuchsia-400/70 bg-fuchsia-600/25 px-3.5 py-2 text-xs font-black tracking-wider text-fuchsia-200 shadow-[0_0_20px_rgba(217,70,239,0.35)]">
              🧪 練習問題（スコア対象外）
            </div>
          )}
          <div className="flex items-center gap-2 rounded-xl border border-amber-400/50 bg-gradient-to-r from-amber-500/20 to-yellow-500/10 px-4 py-2">
            <Flame className="h-4 w-4 text-amber-300" />
            <span className="text-sm font-black tracking-wider text-amber-200">
              第{gameState.current_period}ピリオド
            </span>
            <span className="text-slate-500">/</span>
            <span className="font-mono-num text-sm font-black text-cyan-300">
              {gameState.is_practice
                ? `練習${gameState.current_question_number}`
                : `第${gameState.current_question_number}問`}
            </span>
          </div>

          <div className="flex items-center gap-2 rounded-xl border border-cyan-400/40 bg-cyan-950/50 px-4 py-2">
            <Users className="h-4 w-4 text-cyan-300" />
            <span className="text-xs font-bold text-slate-300">参加者</span>
            <span className="font-mono-num text-lg font-black text-cyan-300">
              {participantCount}
            </span>
            <span className="text-xs font-bold text-slate-400">名</span>
          </div>
        </div>
      </header>

      {/* メインステージ */}
      <main className="relative z-10 flex flex-1 flex-col justify-center p-6 sm:p-8">
        {/* ================= 1. 待機中 ================= */}
        {gameState.status === 'waiting' && hasLoadedQuestionContent && (
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div
                className={`inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-xs font-black tracking-widest ${
                  gameState.is_practice
                    ? 'border-fuchsia-400/60 bg-fuchsia-500/20 text-fuchsia-200'
                    : 'border-cyan-400/50 bg-cyan-500/15 text-cyan-300'
                }`}
              >
                <Radio className="h-4 w-4 animate-pulse" />
                {gameState.is_practice
                  ? `🧪 第${gameState.current_period}ピリオド・練習問題（スコア対象外）スタンバイ`
                  : `第${gameState.current_period}ピリオド・第${gameState.current_question_number}問 スタンバイ（回答開始までお待ちください）`}
              </div>
              {showQrOnWaiting && (
                <div className="flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-950/85 px-3 py-1.5 text-xs text-slate-300">
                  <QrCode className="h-4 w-4 text-cyan-300" />
                  参加URL: <span className="font-mono-num text-cyan-300">{joinUrl}</span>
                </div>
              )}
            </div>

            {gameState.question_title && (
              <div className="rounded-3xl border-2 border-amber-400/50 bg-slate-950/90 px-8 py-5 text-center shadow-[0_0_50px_rgba(251,191,36,0.16)]">
                <p className="text-2xl font-black leading-snug text-white sm:text-4xl">
                  {gameState.question_title}
                </p>
              </div>
            )}

            {renderMediaBlock('max-h-[42vh]')}

            {(gameState.choice_a ||
              gameState.choice_b ||
              gameState.choice_c ||
              gameState.choice_d) && (
              <div className="grid gap-3 md:grid-cols-2">
                {CHOICES.map((c) => {
                  const text = getChoiceText(gameState, c)
                  return (
                    <div
                      key={c}
                      className="flex items-center gap-4 rounded-2xl border border-slate-700/80 bg-slate-950/85 px-5 py-3.5"
                    >
                      <span
                        className={`font-display flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br ${CHOICE_META[c].bgGradient} text-2xl font-black text-white shadow`}
                      >
                        {c}
                      </span>
                      <span className="text-lg font-black text-white">
                        {text || '---'}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {gameState.status === 'waiting' && !hasLoadedQuestionContent && (
          <div className="mx-auto grid w-full max-w-6xl gap-6 lg:grid-cols-12">
            <div
              className={`flex flex-col justify-center rounded-3xl border-2 border-amber-400/40 bg-slate-950/80 p-8 shadow-[0_0_70px_rgba(251,191,36,0.16)] ${
                showQrOnWaiting ? 'lg:col-span-8' : 'lg:col-span-12'
              }`}
            >
              <div className="inline-flex w-fit items-center gap-2 rounded-full border border-cyan-400/50 bg-cyan-500/15 px-4 py-1.5 text-xs font-black tracking-widest text-cyan-300">
                <Radio className="h-4 w-4 animate-pulse" />
                STAND BY — まもなく第{gameState.current_period}ピリオド 第
                {gameState.current_question_number}問！
              </div>

              <h2 className="text-gold-gradient mt-5 text-4xl font-black leading-tight sm:text-5xl">
                スマホで参加して
                <br />
                早押しチャンピオンを目指せ！
              </h2>

              <p className="mt-4 text-sm text-slate-300 sm:text-base">
                正解数が多い順 ＞ 同数の場合は合計回答タイム（ミリ秒）が早い順で順位決定！
              </p>

              <div className="mt-7">
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-xs font-black tracking-widest text-amber-300">
                    エントリー済みプレイヤー（{participantCount}名）
                  </span>
                </div>
                {participants.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/50 py-8 text-center text-sm text-slate-400">
                    参加者のエントリーを待っています...
                  </div>
                ) : (
                  <div className="grid max-h-56 grid-cols-2 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-3 md:grid-cols-4">
                    {participants.map((p, idx) => (
                      <div
                        key={p.id}
                        className="flex items-center gap-2 rounded-xl border border-cyan-400/30 bg-gradient-to-r from-slate-900 to-slate-800/90 px-3 py-2 shadow"
                      >
                        <span className="font-mono-num flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-amber-400/20 text-xs font-black text-amber-300">
                          {idx + 1}
                        </span>
                        <span className="truncate text-sm font-bold text-white">
                          {p.nickname}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {showQrOnWaiting && (
              <div className="flex flex-col items-center justify-center rounded-3xl border-2 border-cyan-400/50 bg-slate-950/90 p-7 text-center shadow-[0_0_50px_rgba(0,229,255,0.18)] lg:col-span-4">
                <div className="mb-3 flex items-center gap-2 text-sm font-black tracking-wider text-cyan-300">
                  <QrCode className="h-5 w-5" />
                  参加用 QR コード
                </div>
                <div className="rounded-2xl bg-white p-4 shadow-[0_0_30px_rgba(255,255,255,0.25)]">
                  <QRCodeSVG value={joinUrl} size={196} level="M" />
                </div>
                <p className="mt-4 text-xs font-bold text-slate-300">
                  カメラで読み取ってニックネームを入力！
                </p>
                <p className="mt-1.5 break-all rounded-lg bg-slate-900 px-3 py-1.5 font-mono-num text-[11px] text-cyan-300">
                  {joinUrl}
                </p>
              </div>
            )}
          </div>
        )}

        {/* ================= 1.5 映像導入フェーズ（問題文・選択肢・映像問題ラベルなし） ================= */}
        {gameState.status === 'video_intro' && (
          <div className="mx-auto flex w-full max-w-6xl flex-col items-center gap-4">
            <div className="flex w-full items-center justify-between gap-3">
              {gameState.is_practice ? (
                <span className="rounded-full border border-fuchsia-400/70 bg-fuchsia-600/30 px-4 py-1 text-xs font-black text-fuchsia-200">
                  🧪 練習問題（スコア対象外）
                </span>
              ) : (
                <span className="font-display text-xs font-bold tracking-[0.22em] text-cyan-300/80">
                  SCREEN PLAYBACK
                </span>
              )}

              {gameState.media_url && (
                <button
                  type="button"
                  onClick={() => {
                    const nextMuted = !introVideoMuted
                    setIntroVideoMuted(nextMuted)
                    if (introVideoRef.current) {
                      introVideoRef.current.muted = nextMuted
                      if (introVideoRef.current.paused) {
                        void introVideoRef.current.play().catch(() => {})
                      }
                    }
                  }}
                  className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-4 py-1.5 text-xs font-black transition ${
                    introVideoMuted
                      ? 'animate-pulse border-amber-300 bg-amber-400 text-slate-950'
                      : 'border-cyan-400/60 bg-cyan-500/20 text-cyan-200'
                  }`}
                >
                  {introVideoMuted ? (
                    <>
                      <VolumeX className="h-4 w-4" />
                      ミュート中（クリックで音声ON）
                    </>
                  ) : (
                    <>
                      <Volume2 className="h-4 w-4" />
                      音声ON
                    </>
                  )}
                </button>
              )}
            </div>

            {gameState.media_url ? (
              <div className="w-full overflow-hidden rounded-3xl border-2 border-cyan-400/50 bg-black p-2 shadow-[0_0_60px_rgba(0,229,255,0.22)]">
                <video
                  ref={introVideoRef}
                  src={gameState.media_url}
                  autoPlay
                  controls
                  playsInline
                  muted={introVideoMuted}
                  className="mx-auto max-h-[72vh] w-full rounded-2xl bg-black object-contain"
                />
              </div>
            ) : (
              <div className="w-full rounded-3xl border border-slate-700 bg-slate-950/85 p-12 text-center text-sm font-bold text-slate-400">
                再生する動画URLが設定されていません
              </div>
            )}
          </div>
        )}

        {/* ================= 2. シンキングタイム ================= */}
        {gameState.status === 'thinking' && (
          <div className="mx-auto flex w-full max-w-6xl flex-col items-center gap-5">
            <div className="flex flex-wrap items-center justify-center gap-3">
              {gameState.is_practice && (
                <span className="rounded-full border-2 border-fuchsia-400/70 bg-fuchsia-600/30 px-5 py-2 text-sm font-black tracking-wider text-fuchsia-100 shadow-[0_0_25px_rgba(217,70,239,0.45)]">
                  🧪 練習問題（スコア対象外）
                </span>
              )}
              <div className="flex items-center gap-3 rounded-full border-2 border-rose-500/70 bg-rose-600/20 px-6 py-2 shadow-[0_0_35px_rgba(244,63,94,0.45)]">
                <span className="h-3 w-3 animate-ping rounded-full bg-rose-400" />
                <span className="font-display text-lg font-black tracking-[0.2em] text-rose-200">
                  THINKING TIME — 回答受付中！
                </span>
              </div>
            </div>

            {gameState.question_title && (
              <div className="w-full rounded-2xl border border-amber-400/50 bg-slate-950/90 px-8 py-4 text-center shadow-[0_0_40px_rgba(251,191,36,0.15)]">
                <p className="text-2xl font-black text-white sm:text-3xl">
                  {gameState.question_title}
                </p>
              </div>
            )}

            {gameState.question_type !== 'video' &&
              gameState.media_type !== 'none' &&
              gameState.media_url && (
                <div className="w-full">{renderMediaBlock('max-h-[34vh]')}</div>
              )}

            <div className="grid w-full items-center gap-6 md:grid-cols-2">
              {/* カウントダウンタイマー */}
              <div className="flex flex-col items-center justify-center rounded-3xl border-2 border-cyan-400/50 bg-slate-950/85 p-6 shadow-[0_0_60px_rgba(0,229,255,0.2)]">
                <div className="mb-2 flex items-center gap-2 text-xs font-black tracking-widest text-cyan-300">
                  <Timer className="h-4 w-4" />
                  REMAINING TIME
                </div>
                <div
                  className={`relative flex h-44 w-44 items-center justify-center rounded-full border-8 transition-colors ${
                    remainingMs <= 0
                      ? 'border-rose-500 bg-rose-950/40 text-rose-300'
                      : isUrgent
                        ? 'animate-pulse border-rose-500 bg-rose-950/30 text-rose-400 shadow-[0_0_55px_rgba(244,63,94,0.75)]'
                        : 'border-cyan-400 bg-cyan-950/20 text-white shadow-[0_0_50px_rgba(0,229,255,0.4)]'
                  }`}
                >
                  <div className="text-center">
                    <div className="font-display text-6xl font-black tracking-tight">
                      {remainingMs <= 0 ? '0' : remainingSecCeil}
                    </div>
                    <div className="font-mono-num mt-0.5 text-sm font-bold text-amber-300">
                      {remainingSecFloat}s
                    </div>
                  </div>
                </div>
                <div className="mt-5 h-3 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className={`h-full transition-all duration-75 ${
                      isUrgent
                        ? 'bg-gradient-to-r from-rose-600 to-amber-400'
                        : 'bg-gradient-to-r from-cyan-400 to-blue-500'
                    }`}
                    style={{ width: `${timerProgress}%` }}
                  />
                </div>
              </div>

              {/* 4択ラベル（シンキングタイム中は回答人数・グラフ非公開） */}
              <div className="flex flex-col justify-center rounded-3xl border-2 border-amber-400/50 bg-slate-950/85 p-6 shadow-[0_0_60px_rgba(251,191,36,0.16)]">
                <p className="text-xs font-black tracking-widest text-amber-300">
                  CHOICES — スマホで A・B・C・D をタップ！
                </p>

                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {CHOICES.map((c) => {
                    const text = getChoiceText(gameState, c)
                    return (
                      <div
                        key={c}
                        className="flex items-center gap-3 rounded-2xl border border-slate-700/80 bg-slate-900/90 px-4 py-3.5"
                      >
                        <div
                          className={`font-display flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br ${CHOICE_META[c].bgGradient} text-xl font-black text-white shadow`}
                        >
                          {c}
                        </div>
                        <span className="truncate text-base font-black text-white">
                          {text || `選択肢 ${c}`}
                        </span>
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ================= 2.5 回答締切直後（集計非公開状態） ================= */}
        {isClosedPhase && (
          <div className="mx-auto w-full max-w-6xl space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center gap-2 rounded-full border border-rose-400/60 bg-rose-500/20 px-4 py-1 text-xs font-black tracking-widest text-rose-200">
                    TIME UP — 回答受付終了！
                  </div>
                  {gameState.is_practice && (
                    <span className="rounded-full border border-fuchsia-400/70 bg-fuchsia-600/30 px-3.5 py-1 text-xs font-black text-fuchsia-200">
                      🧪 練習問題（スコア対象外）
                    </span>
                  )}
                </div>
                <h2 className="text-gold-gradient mt-2 text-3xl font-black sm:text-4xl">
                  回答を締め切りました！アンサーチェックをお待ちください...
                </h2>
              </div>
            </div>

            {gameState.question_title && (
              <div className="rounded-2xl border border-slate-700 bg-slate-950/80 px-6 py-3 text-lg font-bold text-amber-100">
                Q. {gameState.question_title}
              </div>
            )}

            {gameState.question_type !== 'video' &&
              gameState.media_type !== 'none' &&
              gameState.media_url && <div>{renderMediaBlock('max-h-[30vh]')}</div>}

            <div className="grid gap-4 md:grid-cols-2">
              {CHOICES.map((c) => {
                const meta = CHOICE_META[c]
                const choiceText = getChoiceText(gameState, c)
                return (
                  <div
                    key={c}
                    className="flex items-center gap-4 rounded-3xl border-2 border-slate-700/90 bg-slate-950/85 p-5"
                  >
                    <div
                      className={`font-display flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border-2 bg-gradient-to-br ${meta.bgGradient} ${meta.border} text-3xl font-black text-white shadow-lg`}
                    >
                      {c}
                    </div>
                    <span className="truncate text-xl font-black text-white">
                      {choiceText || `選択肢 ${c}`}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* ================= 3 & 4. アンサーチェック / 正解発表 ================= */}
        {(isAnswerCheckPhase || isRevealPhase) && (
          <div className="mx-auto w-full max-w-6xl space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <div
                    className={`inline-flex items-center gap-2 rounded-full border px-4 py-1 text-xs font-black tracking-widest ${
                      showCorrectHighlight
                        ? 'border-amber-300 bg-amber-400/20 text-amber-200'
                        : 'border-cyan-400/60 bg-cyan-500/20 text-cyan-200'
                    }`}
                  >
                    {showCorrectHighlight
                      ? 'ANSWER REVEAL — 正解発表！！'
                      : 'ANSWER CHECK — 回答分布公開！'}
                  </div>
                  {gameState.is_practice && (
                    <span className="rounded-full border border-fuchsia-400/70 bg-fuchsia-600/30 px-3.5 py-1 text-xs font-black text-fuchsia-200">
                      🧪 練習問題（スコア対象外）
                    </span>
                  )}
                </div>
                <h2 className="text-gold-gradient mt-2 text-3xl font-black sm:text-4xl">
                  {showCorrectHighlight && gameState.correct_choice
                    ? `正解はこちら！「${gameState.correct_choice}${
                        getChoiceText(gameState, gameState.correct_choice)
                          ? `：${getChoiceText(gameState, gameState.correct_choice)}`
                          : ''
                      }」！！`
                    : 'みんなの回答分布（アンサーチェック）'}
                </h2>
              </div>

              <div className="rounded-2xl border border-cyan-400/40 bg-slate-950/90 px-5 py-3 text-right">
                <p className="text-xs font-bold text-slate-400">総回答数</p>
                <p className="font-mono-num text-2xl font-black text-cyan-300">
                  {answeredCount}{' '}
                  <span className="text-sm text-slate-400">/ {participantCount}人</span>
                </p>
              </div>
            </div>

            {gameState.question_title && (
              <div className="rounded-2xl border border-slate-700 bg-slate-950/80 px-6 py-3 text-lg font-bold text-amber-100">
                Q. {gameState.question_title}
              </div>
            )}

            {hasRevealMedia ? (
              <div className="rounded-3xl border-2 border-amber-300/70 bg-gradient-to-b from-amber-500/15 via-slate-950/90 to-slate-950 p-3 shadow-[0_0_50px_rgba(251,191,36,0.28)]">
                <div className="mb-2 flex items-center justify-between px-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-400 px-3 py-0.5 text-xs font-black text-slate-950">
                    <Sparkles className="h-3.5 w-3.5" />
                    正解発表メディア
                  </span>
                  {gameState.reveal_media_type === 'video' && (
                    <button
                      type="button"
                      onClick={() => {
                        const nextMuted = !revealVideoMuted
                        setRevealVideoMuted(nextMuted)
                        if (revealVideoRef.current) {
                          revealVideoRef.current.muted = nextMuted
                          if (revealVideoRef.current.paused) {
                            void revealVideoRef.current.play().catch(() => {})
                          }
                        }
                      }}
                      className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-black transition ${
                        revealVideoMuted
                          ? 'border-amber-300 bg-amber-400 text-slate-950 animate-pulse'
                          : 'border-cyan-400/60 bg-cyan-500/20 text-cyan-200'
                      }`}
                    >
                      {revealVideoMuted ? (
                        <>
                          <VolumeX className="h-3.5 w-3.5" />
                          ミュート中（クリックで音声ON）
                        </>
                      ) : (
                        <>
                          <Volume2 className="h-3.5 w-3.5" />
                          音声ON
                        </>
                      )}
                    </button>
                  )}
                </div>

                {gameState.reveal_media_type === 'image' && gameState.reveal_media_url && (
                  <div className="overflow-hidden rounded-2xl bg-black/85 p-2">
                    <img
                      src={gameState.reveal_media_url}
                      alt="正解発表メディア"
                      className="mx-auto max-h-[38vh] w-auto rounded-xl object-contain"
                    />
                  </div>
                )}

                {gameState.reveal_media_type === 'video' && gameState.reveal_media_url && (
                  <div className="overflow-hidden rounded-2xl bg-black p-1">
                    <video
                      ref={revealVideoRef}
                      src={gameState.reveal_media_url}
                      autoPlay
                      controls
                      playsInline
                      muted={revealVideoMuted}
                      className="mx-auto max-h-[38vh] w-full rounded-xl bg-black object-contain"
                    />
                  </div>
                )}
              </div>
            ) : (
              gameState.question_type !== 'video' &&
              gameState.media_type !== 'none' &&
              gameState.media_url && <div>{renderMediaBlock('max-h-[28vh]')}</div>
            )}

            <div className="grid gap-4 md:grid-cols-2">
              {choiceStats.map((stat) => {
                const meta = CHOICE_META[stat.choice]
                const choiceText = getChoiceText(gameState, stat.choice)
                const hasCorrect = showCorrectHighlight
                const isWinner = showCorrectHighlight && gameState.correct_choice === stat.choice
                const isDimmed = hasCorrect && !isWinner

                return (
                  <div
                    key={stat.choice}
                    onClick={() => onSelectCorrectChoice?.(stat.choice)}
                    className={`relative overflow-hidden rounded-3xl border-2 p-5 transition-all duration-500 ${
                      onSelectCorrectChoice ? 'cursor-pointer hover:brightness-110' : ''
                    } ${
                      isWinner
                        ? 'animate-correct-flash border-amber-300 bg-gradient-to-br from-amber-500/25 via-slate-900 to-yellow-500/20'
                        : isDimmed
                          ? 'border-slate-800 bg-slate-950/60 opacity-40'
                          : 'border-slate-700/90 bg-slate-950/85'
                    }`}
                  >
                    {isWinner && (
                      <div className="animate-gold-sweep pointer-events-none absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-amber-200/35 to-transparent" />
                    )}

                    <div className="relative z-10 flex items-center justify-between gap-4">
                      <div className="flex min-w-0 items-center gap-4">
                        <div
                          className={`font-display flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border-2 bg-gradient-to-br ${meta.bgGradient} ${meta.border} text-3xl font-black text-white shadow-lg`}
                        >
                          {stat.choice}
                        </div>
                        <div className="min-w-0">
                          {choiceText && (
                            <p className="truncate text-base font-black text-amber-100">
                              {choiceText}
                            </p>
                          )}
                          <div className="flex items-baseline gap-2">
                            <span className="font-mono-num text-3xl font-black text-white">
                              {stat.count}
                            </span>
                            <span className="text-sm font-bold text-slate-300">人</span>
                            <span className="font-mono-num text-sm font-extrabold text-cyan-300">
                              ({stat.percentage.toFixed(1)}%)
                            </span>
                          </div>
                        </div>
                      </div>

                      {isWinner && (
                        <div className="flex shrink-0 items-center gap-1.5 rounded-2xl border-2 border-amber-300 bg-amber-400 px-3.5 py-2 text-slate-950 shadow-[0_0_25px_rgba(251,191,36,0.8)]">
                          <CheckCircle2 className="h-5 w-5" />
                          <span className="text-base font-black">正解！</span>
                        </div>
                      )}
                    </div>

                    <div className="relative z-10 mt-4 h-6 w-full overflow-hidden rounded-full border border-slate-700 bg-slate-900">
                      <div
                        className={`h-full rounded-full bg-gradient-to-r ${meta.barColor} transition-all duration-700 ease-out`}
                        style={{ width: `${Math.max(stat.count > 0 ? 4 : 0, stat.percentage)}%` }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* ================= 4 & 5. ピリオド / 総合ランキング（4位以下順次表示・TOP3シークレット） ================= */}
        {(gameState.status === 'period_ranking' || gameState.status === 'overall_ranking') && (
          <div className="mx-auto w-full max-w-5xl space-y-5">
            <div className="text-center">
              <div className="inline-flex items-center gap-2 rounded-full border border-amber-400/60 bg-amber-500/15 px-5 py-1.5 text-xs font-black tracking-[0.2em] text-amber-300">
                <Trophy className="h-4 w-4" />
                {isPeriodRanking
                  ? `PERIOD ${gameState.current_period} RANKING`
                  : 'GRAND OVERALL RANKING'}
              </div>
              <h2 className="text-gold-gradient mt-2 text-3xl font-black sm:text-5xl">
                {isPeriodRanking
                  ? `第${gameState.current_period}ピリオド ランキング発表！`
                  : '🏆 総合ランキング発表！ 🏆'}
              </h2>
              <p className="mt-1 text-xs font-bold text-slate-300">
                {revealedTopRank <= 1
                  ? '全順位発表完了！チャンピオンおめでとうございます！'
                  : revealedTopRank === 2
                    ? '3位・2位を発表！残るは第1位（チャンピオン）！'
                    : revealedTopRank === 3
                      ? '第3位を発表！続いて2位・1位を発表します！'
                      : '最下位から4位まで順番に発表！（1位〜3位はこのあと！）'}
              </p>
              <p className="mt-0.5 text-[11px] font-bold text-slate-400">
                順位ルール：正解数が多い順 ＞ 同じ正解数は合計回答タイムが早い順（ミリ秒）
              </p>
            </div>

            {activeAllRankings.length === 0 ? (
              <div className="rounded-3xl border border-slate-700 bg-slate-950/80 p-12 text-center text-slate-400">
                まだ参加者データがありません
              </div>
            ) : (
              <div className="space-y-3">
                {/* 未開示TOP3 シークレット枠（1位まで開いたら非表示） */}
                {revealedTopRank > 1 && (
                  <div className="relative overflow-hidden rounded-3xl border-2 border-amber-400/70 bg-gradient-to-r from-amber-500/20 via-slate-900/95 to-amber-500/20 px-6 py-4 shadow-[0_0_40px_rgba(251,191,36,0.28)]">
                    <div className="animate-gold-sweep pointer-events-none absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-amber-200/20 to-transparent" />
                    <div className="relative z-10 flex flex-wrap items-center justify-between gap-4">
                      <div className="flex items-center gap-4">
                        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-300 to-amber-600 text-slate-950 shadow-lg">
                          <Crown className="h-8 w-8" />
                        </div>
                        <div>
                          <div className="inline-flex items-center gap-1.5 rounded-full bg-amber-300 px-3 py-0.5 text-xs font-black text-slate-950">
                            <Award className="h-3.5 w-3.5" />
                            {revealedTopRank === 2
                              ? '第1位（CHAMPION）'
                              : revealedTopRank === 3
                                ? '1位 〜 2位（TOP2）'
                                : '1位 〜 3位（TOP3）'}
                          </div>
                          <div className="text-gold-gradient mt-1 text-2xl font-black sm:text-3xl">
                            {revealedTopRank === 2
                              ? '第1位はこのあと発表！'
                              : revealedTopRank === 3
                                ? '2位・1位はこのあと発表！'
                                : '1位〜3位はこのあと発表！'}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 rounded-2xl border border-amber-400/50 bg-slate-950/80 px-4 py-2 text-right">
                        <span className="font-display text-lg font-black tracking-widest text-amber-300">
                          {revealedTopRank === 2
                            ? '3位・2位 発表済み'
                            : revealedTopRank === 3
                              ? '3位 発表済み'
                              : fourthAndBelowRankings.length > 0 &&
                                  revealedRankCount >= fourthAndBelowRankings.length
                                ? '4位まで発表完了！'
                                : 'TOP3 シークレット'}
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {/* 手動開示済みの TOP3（1位・2位・3位）カード */}
                {revealedTopEntries.length > 0 && (
                  <div className="space-y-2.5">
                    {revealedTopEntries.map((entry) => {
                      if (entry.rank === 1) {
                        return (
                          <div
                            key={entry.participantId}
                            className="animate-rank-pop relative overflow-hidden rounded-3xl border-2 border-amber-300 bg-gradient-to-r from-amber-500/35 via-yellow-500/20 to-amber-500/35 px-6 py-5 shadow-[0_0_55px_rgba(251,191,36,0.6)]"
                          >
                            <div className="animate-gold-sweep pointer-events-none absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-white/30 to-transparent" />
                            <div className="relative z-10 flex flex-wrap items-center justify-between gap-4">
                              <div className="flex items-center gap-4">
                                <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-300 to-amber-600 text-slate-950 shadow-lg">
                                  <Crown className="h-10 w-10" />
                                </div>
                                <div>
                                  <div className="inline-flex items-center gap-1.5 rounded-full bg-amber-300 px-3 py-0.5 text-xs font-black text-slate-950">
                                    {isPeriodRanking
                                      ? `第${gameState.current_period}ピリオドチャンピオン！`
                                      : '総合グランドチャンピオン！'}
                                  </div>
                                  <div className="text-gold-gradient mt-1 text-3xl font-black sm:text-4xl">
                                    {entry.nickname}
                                  </div>
                                </div>
                              </div>

                              <div className="text-right">
                                <div className="font-mono-num text-3xl font-black text-amber-200">
                                  {entry.correctCount} <span className="text-base">問正解</span>
                                </div>
                                <div className="font-mono-num text-base font-bold text-cyan-300">
                                  合計タイム: {formatTimeMs(entry.totalTimeMs, 3)}
                                </div>
                              </div>
                            </div>
                          </div>
                        )
                      }

                      const isSecond = entry.rank === 2
                      return (
                        <div
                          key={entry.participantId}
                          className={`animate-rank-pop flex items-center justify-between rounded-2xl border-2 px-5 py-3.5 ${
                            isSecond
                              ? 'border-slate-300/80 bg-gradient-to-r from-slate-700/50 to-slate-900/95 shadow-[0_0_30px_rgba(203,213,225,0.22)]'
                              : 'border-amber-500/70 bg-gradient-to-r from-amber-900/45 to-slate-900/95 shadow-[0_0_26px_rgba(217,119,6,0.22)]'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-4">
                            <span
                              className={`font-display flex h-11 min-w-14 shrink-0 items-center justify-center rounded-xl px-2.5 text-lg font-black ${
                                isSecond
                                  ? 'bg-slate-200 text-slate-950'
                                  : 'bg-amber-600 text-white'
                              }`}
                            >
                              {entry.rank}位
                            </span>
                            <div className="flex min-w-0 items-center gap-2">
                              <Award
                                className={`h-5 w-5 shrink-0 ${
                                  isSecond ? 'text-slate-200' : 'text-amber-400'
                                }`}
                              />
                              <span className="truncate text-2xl font-black text-white">
                                {entry.nickname}
                              </span>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-baseline gap-4 text-right">
                            <span className="font-mono-num text-2xl font-black text-amber-300">
                              {entry.correctCount}
                              <span className="ml-0.5 text-xs text-slate-300">問</span>
                            </span>
                            <span className="font-mono-num min-w-28 text-sm font-bold text-cyan-300">
                              {formatTimeMs(entry.totalTimeMs, 3)}
                            </span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}

                {fourthAndBelowRankings.length === 0 ? (
                  revealedTopRank > TOP_HIDDEN_RANK_LIMIT ? (
                    <div className="rounded-2xl border border-cyan-500/40 bg-slate-950/85 px-6 py-8 text-center">
                      <p className="text-xl font-black text-cyan-200">
                        {activeAllRankings.length <= TOP_HIDDEN_RANK_LIMIT
                          ? '全員TOP3！'
                          : '全員が同率3位以内です！'}
                      </p>
                      <p className="mt-1.5 text-xs font-bold text-slate-400">
                        {activeAllRankings.length <= TOP_HIDDEN_RANK_LIMIT
                          ? `現在の参加者は${activeAllRankings.length}名のため、4位以下の該当者はいません。運営操作で3位から順に発表してください。`
                          : '4位以下の該当者はいません。運営操作でTOP3を発表してください！'}
                      </p>
                    </div>
                  ) : null
                ) : (
                  <div className="max-h-[42vh] space-y-2.5 overflow-y-auto pr-1">
                    {visibleFourthAndBelowRankings.map((entry) => {
                      const isFourth = entry.rank === 4
                      return (
                        <div
                          key={entry.participantId}
                          className={`animate-rank-pop flex items-center justify-between rounded-2xl border px-5 py-3 ${
                            isFourth
                              ? 'border-amber-400/60 bg-gradient-to-r from-amber-500/15 via-slate-900/95 to-cyan-500/15 shadow-[0_0_24px_rgba(251,191,36,0.2)]'
                              : 'border-cyan-500/30 bg-slate-950/85'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-4">
                            <span
                              className={`font-display flex h-10 min-w-14 shrink-0 items-center justify-center rounded-xl px-2 text-base font-black ${
                                isFourth
                                  ? 'bg-amber-400 text-slate-950'
                                  : 'bg-cyan-500/20 text-cyan-300'
                              }`}
                            >
                              {entry.rank}位
                            </span>
                            <span className="truncate text-xl font-black text-white">
                              {entry.nickname}
                            </span>
                          </div>

                          <div className="flex shrink-0 items-baseline gap-4 text-right">
                            <span className="font-mono-num text-xl font-black text-amber-300">
                              {entry.correctCount}
                              <span className="ml-0.5 text-xs text-slate-300">問</span>
                            </span>
                            <span className="font-mono-num min-w-28 text-sm font-bold text-cyan-300">
                              {formatTimeMs(entry.totalTimeMs, 3)}
                            </span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  )
}
