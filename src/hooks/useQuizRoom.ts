import { useCallback, useEffect, useRef, useState } from 'react'
import {
  fetchAllAnswers,
  fetchGameState,
  fetchParticipants,
  fetchQuestions,
  getServerClockOffsetMs,
  isServerClockSynced,
  subscribeQuizRealtime,
  syncServerClockOffset,
} from '../lib/quizService'
import { formatSupabaseError } from '../lib/supabase'
import type {
  Answer,
  GameState,
  Participant,
  Question,
  RealtimeSignal,
  VideoAction,
} from '../types/quiz'

interface UseQuizRoomOptions {
  /** ホスト・投影画面は全回答・全参加者・問題リストを取得する */
  includeHostData?: boolean
  onQuestionStartSignal?: (gameState: GameState) => void
  onStateChange?: (gameState: GameState) => void
  onVideoControl?: (action: VideoAction) => void
  onDataReset?: () => void
}

export function useQuizRoom(options: UseQuizRoomOptions = {}) {
  const { includeHostData = false } = options
  const [gameState, setGameState] = useState<GameState | null>(null)
  const [questions, setQuestions] = useState<Question[]>([])
  const [participants, setParticipants] = useState<Participant[]>([])
  const [answers, setAnswers] = useState<Answer[]>([])
  const [clockOffsetMs, setClockOffsetMs] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const callbacksRef = useRef(options)
  callbacksRef.current = options

  const lastSeenQuestionIdRef = useRef<string | null>(null)
  const lastAppliedKeyRef = useRef<string | null>(null)
  const lastAppliedUpdatedAtMsRef = useRef<number>(0)
  const answersRefreshTimerRef = useRef<number | null>(null)
  const participantsRefreshTimerRef = useRef<number | null>(null)
  const questionsRefreshTimerRef = useRef<number | null>(null)

  const applyGameState = useCallback((next: GameState, isInitial = false) => {
    const nextUpdatedMs = next.updated_at ? new Date(next.updated_at).getTime() : 0
    if (
      !isInitial &&
      Number.isFinite(nextUpdatedMs) &&
      lastAppliedUpdatedAtMsRef.current > 0 &&
      nextUpdatedMs < lastAppliedUpdatedAtMsRef.current
    ) {
      return
    }

    const stateKey = [
      next.updated_at,
      next.status,
      next.is_practice ? '1' : '0',
      next.question_type ?? 'normal',
      next.question_id,
      next.thinking_started_at ?? '',
      next.thinking_duration_sec,
      next.correct_choice ?? '',
      next.revealed_rank,
      next.reveal_media_url ?? '',
      next.reveal_media_type ?? 'none',
    ].join('|')

    if (lastAppliedKeyRef.current === stateKey) {
      return
    }
    lastAppliedKeyRef.current = stateKey
    if (Number.isFinite(nextUpdatedMs)) {
      lastAppliedUpdatedAtMsRef.current = nextUpdatedMs
    }
    setGameState(next)
    if (
      next.status === 'thinking' &&
      next.question_id !== lastSeenQuestionIdRef.current
    ) {
      lastSeenQuestionIdRef.current = next.question_id
      if (!isInitial) {
        callbacksRef.current.onQuestionStartSignal?.(next)
      }
    }
    callbacksRef.current.onStateChange?.(next)
  }, [])

  const loadAll = useCallback(
    async (isInitial = false) => {
      try {
        const [clockSync, state] = await Promise.all([
          syncServerClockOffset(),
          fetchGameState(),
        ])
        if (clockSync.synced) {
          setClockOffsetMs(clockSync.offsetMs)
        }
        applyGameState(state, isInitial)

        if (includeHostData) {
          const [pList, aList] = await Promise.all([
            fetchParticipants(),
            fetchAllAnswers(),
          ])
          setParticipants(pList)
          setAnswers(aList)

          try {
            const qList = await fetchQuestions()
            setQuestions(qList)
            setError(null)
          } catch (qErr) {
            setError(formatSupabaseError(qErr))
          }
        } else {
          setError(null)
        }
      } catch (err) {
        setError(formatSupabaseError(err))
      } finally {
        setLoading(false)
      }
    },
    [applyGameState, includeHostData],
  )

  const scheduleAnswersRefresh = useCallback(() => {
    if (!includeHostData) return
    if (answersRefreshTimerRef.current) {
      window.clearTimeout(answersRefreshTimerRef.current)
    }
    answersRefreshTimerRef.current = window.setTimeout(async () => {
      try {
        const aList = await fetchAllAnswers()
        setAnswers(aList)
      } catch {
        // ignore transient refresh error
      }
    }, 110)
  }, [includeHostData])

  const scheduleParticipantsRefresh = useCallback(() => {
    if (!includeHostData) return
    if (participantsRefreshTimerRef.current) {
      window.clearTimeout(participantsRefreshTimerRef.current)
    }
    participantsRefreshTimerRef.current = window.setTimeout(async () => {
      try {
        const pList = await fetchParticipants()
        setParticipants(pList)
      } catch {
        // ignore transient refresh error
      }
    }, 150)
  }, [includeHostData])

  const scheduleQuestionsRefresh = useCallback(() => {
    if (!includeHostData) return
    if (questionsRefreshTimerRef.current) {
      window.clearTimeout(questionsRefreshTimerRef.current)
    }
    questionsRefreshTimerRef.current = window.setTimeout(async () => {
      try {
        const qList = await fetchQuestions()
        setQuestions(qList)
      } catch {
        // ignore transient refresh error
      }
    }, 100)
  }, [includeHostData])

  useEffect(() => {
    void loadAll(true)

    const unsubscribe = subscribeQuizRealtime({
      onSignal: (signal: RealtimeSignal) => {
        if (signal.type === 'video_control' && signal.videoAction) {
          callbacksRef.current.onVideoControl?.(signal.videoAction)
          return
        }

        if (signal.type === 'questions_updated') {
          scheduleQuestionsRefresh()
          return
        }

        if (signal.type === 'data_reset') {
          lastSeenQuestionIdRef.current = null
          lastAppliedUpdatedAtMsRef.current = 0
          lastAppliedKeyRef.current = null
          if (signal.gameState) {
            applyGameState(signal.gameState)
          }
          if (includeHostData) {
            void loadAll(false)
          }
          callbacksRef.current.onDataReset?.()
          return
        }

        if (signal.type === 'question_start') {
          const receiveNow = Date.now()
          const startedAtMs =
            signal.startedAtMs ??
            (signal.gameState?.thinking_started_at
              ? new Date(signal.gameState.thinking_started_at).getTime()
              : receiveNow)
          const durationSec =
            signal.durationSec ?? signal.gameState?.thinking_duration_sec ?? 10

          const bothServerSynced = isServerClockSynced() && Boolean(signal.serverSynced)
          const effectiveOffset = bothServerSynced
            ? getServerClockOffsetMs()
            : signal.sentAtMs
              ? signal.sentAtMs - receiveNow
              : getServerClockOffsetMs()

          setClockOffsetMs(effectiveOffset)

          const adjustedNow = receiveNow + effectiveOffset
          const calcRemainingSec = Math.max(
            0,
            Math.ceil((startedAtMs + durationSec * 1000 - adjustedNow) / 1000),
          )
          console.log('[Quiz][Realtime] question_start受信:', {
            path: typeof window !== 'undefined' ? window.location.pathname : '',
            received_started_at: signal.gameState?.thinking_started_at ?? null,
            device_now: receiveNow,
            adjusted_now: adjustedNow,
            clockOffsetMs: effectiveOffset,
            bothServerSynced,
            durationSec,
            remainingSec: calcRemainingSec,
          })
        }

        if (signal.gameState) {
          applyGameState(signal.gameState)
          if (includeHostData && signal.type === 'state_update') {
            scheduleAnswersRefresh()
          }
        }

        if (signal.type === 'answer_submitted') {
          scheduleAnswersRefresh()
        } else if (signal.type === 'participant_joined') {
          scheduleParticipantsRefresh()
        }
      },
      onTableChange: (table) => {
        if (table === 'game_state') {
          void fetchGameState()
            .then((s) => applyGameState(s))
            .catch(() => {})
          if (includeHostData) {
            scheduleAnswersRefresh()
            scheduleParticipantsRefresh()
          }
        } else if (table === 'questions') {
          scheduleQuestionsRefresh()
        } else if (table === 'answers') {
          scheduleAnswersRefresh()
        } else if (table === 'participants') {
          scheduleParticipantsRefresh()
        }
      },
      onSubscribed: () => {
        void fetchGameState()
          .then((s) => applyGameState(s))
          .catch(() => {})
      },
    })

    return () => {
      unsubscribe()
      if (answersRefreshTimerRef.current) window.clearTimeout(answersRefreshTimerRef.current)
      if (participantsRefreshTimerRef.current)
        window.clearTimeout(participantsRefreshTimerRef.current)
      if (questionsRefreshTimerRef.current)
        window.clearTimeout(questionsRefreshTimerRef.current)
    }
  }, [
    applyGameState,
    includeHostData,
    loadAll,
    scheduleAnswersRefresh,
    scheduleParticipantsRefresh,
    scheduleQuestionsRefresh,
  ])

  return {
    gameState,
    questions,
    participants,
    answers,
    clockOffsetMs,
    loading,
    error,
    reload: () => loadAll(false),
  }
}
