import { useCallback, useEffect, useRef, useState } from 'react'
import {
  fetchAllAnswers,
  fetchGameState,
  fetchParticipants,
  fetchQuestions,
  subscribeQuizRealtime,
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
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const callbacksRef = useRef(options)
  callbacksRef.current = options

  const lastSeenQuestionIdRef = useRef<string | null>(null)
  const answersRefreshTimerRef = useRef<number | null>(null)
  const participantsRefreshTimerRef = useRef<number | null>(null)
  const questionsRefreshTimerRef = useRef<number | null>(null)

  const applyGameState = useCallback((next: GameState, isInitial = false) => {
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
        const state = await fetchGameState()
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
          if (signal.gameState) {
            applyGameState(signal.gameState)
          }
          if (includeHostData) {
            void loadAll(false)
          }
          callbacksRef.current.onDataReset?.()
          return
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
    loading,
    error,
    reload: () => loadAll(false),
  }
}
