export type Choice = 'A' | 'B' | 'C' | 'D'

export type MediaType = 'none' | 'image' | 'video'

export type QuestionType = 'normal' | 'video'

export type VideoAction = 'play' | 'pause' | 'restart'

export type GameStatus =
  | 'waiting'
  | 'video_intro'
  | 'thinking'
  | 'closed'
  | 'answercheck'
  | 'answer_check'
  | 'reveal'
  | 'period_ranking'
  | 'overall_ranking'

export interface Question {
  id: string
  period: number
  question_number: number
  is_practice: boolean
  question_type: QuestionType
  title: string
  choice_a: string
  choice_b: string
  choice_c: string
  choice_d: string
  correct_answer: Choice | null
  media_url: string | null
  media_type: MediaType
  reveal_media_url: string | null
  reveal_media_type: MediaType
  created_at: string
}

export interface GameState {
  id: number
  event_title: string
  status: GameStatus
  current_period: number
  current_question_number: number
  is_practice: boolean
  question_type: QuestionType
  question_id: string
  question_title: string
  choice_a: string
  choice_b: string
  choice_c: string
  choice_d: string
  preset_correct_answer: Choice | null
  media_url: string | null
  media_type: MediaType
  reveal_media_url: string | null
  reveal_media_type: MediaType
  thinking_duration_sec: number
  thinking_started_at: string | null
  correct_choice: Choice | null
  revealed_rank: number
  updated_at: string
}

export interface Participant {
  id: string
  nickname: string
  client_token: string
  created_at: string
}

export interface Answer {
  id: string
  participant_id: string
  period: number
  question_id: string
  question_number: number
  is_practice: boolean
  choice: Choice
  response_time_ms: number
  is_correct: boolean | null
  answered_at: string
}

export interface RankingEntry {
  rank: number
  participantId: string
  nickname: string
  correctCount: number
  totalTimeMs: number
  answeredCount: number
}

export interface ChoiceCount {
  choice: Choice
  count: number
  percentage: number
}

export interface RealtimeSignal {
  type:
    | 'state_update'
    | 'question_start'
    | 'answer_submitted'
    | 'participant_joined'
    | 'questions_updated'
    | 'video_control'
    | 'data_reset'
  gameState?: GameState
  questionId?: string
  participantId?: string
  videoAction?: VideoAction
  startedAtMs?: number
  durationSec?: number
  serverSynced?: boolean
  sentAtMs?: number
}
