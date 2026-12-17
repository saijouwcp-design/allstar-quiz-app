import { isSupabaseConfigured, supabase } from './supabase'
import type {
  Answer,
  Choice,
  GameState,
  GameStatus,
  MediaType,
  Participant,
  Question,
  QuestionType,
  RealtimeSignal,
  VideoAction,
} from '../types/quiz'

const DEMO_STORAGE_KEY = 'allstar_quiz_demo_store_v1'
const DEMO_CHANNEL_NAME = 'allstar_quiz_demo_channel_v1'
const SUPABASE_CHANNEL_NAME = 'allstar-quiz-room'
const STORAGE_BUCKET = 'quiz-media'

interface DemoStore {
  gameState: GameState
  questions: Question[]
  participants: Participant[]
  answers: Answer[]
}

function createInitialGameState(): GameState {
  return {
    id: 1,
    event_title: '忘年会オールスター感謝祭',
    status: 'waiting',
    current_period: 1,
    current_question_number: 1,
    is_practice: false,
    question_type: 'normal',
    question_id: crypto.randomUUID(),
    question_title: '',
    choice_a: '',
    choice_b: '',
    choice_c: '',
    choice_d: '',
    preset_correct_answer: null,
    media_url: null,
    media_type: 'none',
    reveal_media_url: null,
    reveal_media_type: 'none',
    thinking_duration_sec: 10,
    thinking_started_at: null,
    correct_choice: null,
    revealed_rank: 11,
    updated_at: new Date().toISOString(),
  }
}

function normalizeGameState(raw?: Partial<GameState> | null): GameState {
  const merged = { ...createInitialGameState(), ...(raw ?? {}) }
  return {
    ...merged,
    revealed_rank:
      typeof merged.revealed_rank === 'number' && Number.isFinite(merged.revealed_rank)
        ? merged.revealed_rank
        : 11,
  }
}

function readDemoStore(): DemoStore {
  try {
    const raw = localStorage.getItem(DEMO_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DemoStore>
      return {
        gameState: normalizeGameState(parsed.gameState),
        questions: parsed.questions ?? [],
        participants: parsed.participants ?? [],
        answers: parsed.answers ?? [],
      }
    }
  } catch {
    // ignore storage errors
  }
  const initial: DemoStore = {
    gameState: createInitialGameState(),
    questions: [],
    participants: [],
    answers: [],
  }
  writeDemoStore(initial)
  return initial
}

function writeDemoStore(store: DemoStore) {
  try {
    localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(store))
  } catch {
    // ignore storage errors
  }
}

let demoBroadcast: BroadcastChannel | null = null
function getDemoBroadcast(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null
  if (!demoBroadcast) {
    demoBroadcast = new BroadcastChannel(DEMO_CHANNEL_NAME)
  }
  return demoBroadcast
}

const localDemoListeners = new Set<(signal: RealtimeSignal) => void>()

function emitDemoSignal(signal: RealtimeSignal) {
  getDemoBroadcast()?.postMessage(signal)
  localDemoListeners.forEach((cb) => cb(signal))
}

let sharedSupabaseChannel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null
let isChannelSubscribed = false
const signalListeners = new Set<(signal: RealtimeSignal) => void>()
const dbListeners = new Set<
  (table: 'game_state' | 'questions' | 'participants' | 'answers') => void
>()
const subscribedListeners = new Set<() => void>()

let serverClockOffsetMs = 0
let serverClockSynced = false

export function getServerClockOffsetMs(): number {
  return serverClockOffsetMs
}

export function isServerClockSynced(): boolean {
  return serverClockSynced
}

export function getSyncedNowMs(): number {
  return Date.now() + serverClockOffsetMs
}

export async function syncServerClockOffset(): Promise<{
  synced: boolean
  offsetMs: number
}> {
  if (!isSupabaseConfigured || !supabase) {
    serverClockOffsetMs = 0
    serverClockSynced = false
    return { synced: false, offsetMs: 0 }
  }
  try {
    const t0 = Date.now()
    const { data, error } = await supabase.rpc('get_server_time')
    const t1 = Date.now()
    if (error || !data) {
      return { synced: serverClockSynced, offsetMs: serverClockOffsetMs }
    }
    const serverMs = new Date(String(data)).getTime()
    if (!Number.isFinite(serverMs)) {
      return { synced: serverClockSynced, offsetMs: serverClockOffsetMs }
    }
    const localMid = (t0 + t1) / 2
    serverClockOffsetMs = Math.round(serverMs - localMid)
    serverClockSynced = true
    console.log('[Quiz][ClockSync] Supabaseサーバー時刻同期完了:', {
      serverTime: String(data),
      serverMs,
      localMid: Math.round(localMid),
      rttMs: t1 - t0,
      serverOffsetMs: serverClockOffsetMs,
    })
    return { synced: true, offsetMs: serverClockOffsetMs }
  } catch {
    return { synced: serverClockSynced, offsetMs: serverClockOffsetMs }
  }
}

function ensureSupabaseSubscription() {
  if (!supabase || sharedSupabaseChannel) return

  const ch = supabase.channel(SUPABASE_CHANNEL_NAME, {
    config: {
      broadcast: { self: true },
    },
  })

  ch.on('broadcast', { event: 'signal' }, ({ payload }) => {
    const signal = payload as RealtimeSignal
    signalListeners.forEach((cb) => cb(signal))
  })
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'game_state' },
      () => dbListeners.forEach((cb) => cb('game_state')),
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'questions' },
      () => dbListeners.forEach((cb) => cb('questions')),
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'participants' },
      () => dbListeners.forEach((cb) => cb('participants')),
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'answers' },
      () => dbListeners.forEach((cb) => cb('answers')),
    )
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        isChannelSubscribed = true
        subscribedListeners.forEach((cb) => cb())
      } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR') {
        isChannelSubscribed = false
      }
    })

  sharedSupabaseChannel = ch
}

async function broadcastSupabaseSignal(signal: RealtimeSignal) {
  if (!supabase) return
  ensureSupabaseSubscription()
  if (sharedSupabaseChannel) {
    await sharedSupabaseChannel.send({
      type: 'broadcast',
      event: 'signal',
      payload: signal,
    })
  }
}

export function subscribeQuizRealtime(handlers: {
  onSignal: (signal: RealtimeSignal) => void
  onTableChange: (table: 'game_state' | 'questions' | 'participants' | 'answers') => void
  onSubscribed?: () => void
}): () => void {
  if (isSupabaseConfigured && supabase) {
    ensureSupabaseSubscription()
    signalListeners.add(handlers.onSignal)
    dbListeners.add(handlers.onTableChange)
    if (handlers.onSubscribed) {
      subscribedListeners.add(handlers.onSubscribed)
      if (isChannelSubscribed) {
        handlers.onSubscribed()
      }
    }
    return () => {
      signalListeners.delete(handlers.onSignal)
      dbListeners.delete(handlers.onTableChange)
      if (handlers.onSubscribed) {
        subscribedListeners.delete(handlers.onSubscribed)
      }
    }
  }

  localDemoListeners.add(handlers.onSignal)
  const bc = getDemoBroadcast()
  const onMessage = (ev: MessageEvent<RealtimeSignal>) => {
    handlers.onSignal(ev.data)
  }
  const onStorage = (ev: StorageEvent) => {
    if (ev.key === DEMO_STORAGE_KEY) {
      handlers.onTableChange('game_state')
    }
  }
  bc?.addEventListener('message', onMessage)
  window.addEventListener('storage', onStorage)

  return () => {
    localDemoListeners.delete(handlers.onSignal)
    bc?.removeEventListener('message', onMessage)
    window.removeEventListener('storage', onStorage)
  }
}

export async function fetchGameState(): Promise<GameState> {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('game_state')
      .select('*')
      .eq('id', 1)
      .maybeSingle()
    if (error) throw error
    if (!data) {
      const { data: inserted, error: insertErr } = await supabase
        .from('game_state')
        .upsert({ id: 1 }, { onConflict: 'id' })
        .select()
        .single()
      if (insertErr) throw insertErr
      return normalizeGameState(inserted as Partial<GameState>)
    }
    return normalizeGameState(data as Partial<GameState>)
  }
  return readDemoStore().gameState
}

export async function fetchQuestions(): Promise<Question[]> {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('questions')
      .select('*')
      .order('period', { ascending: true })
      .order('is_practice', { ascending: false })
      .order('question_number', { ascending: true })
    if (error) throw error
    return ((data ?? []) as Question[]).map((q) => ({
      ...q,
      is_practice: Boolean(q.is_practice),
      question_type: q.question_type === 'video' ? 'video' : 'normal',
    }))
  }
  return [...readDemoStore().questions]
    .map((q) => ({
      ...q,
      is_practice: Boolean(q.is_practice),
      question_type: (q.question_type === 'video' ? 'video' : 'normal') as QuestionType,
    }))
    .sort(
      (a, b) =>
        a.period - b.period ||
        (a.is_practice === b.is_practice
          ? a.question_number - b.question_number
          : a.is_practice
            ? -1
            : 1),
    )
}

export async function fetchQuestionByPeriodAndNumber(
  period: number,
  questionNumber: number,
  isPractice = false,
): Promise<Question | null> {
  const safePeriod = Math.max(1, Math.round(Number(period) || 1))
  const safeNumber = Math.max(1, Math.round(Number(questionNumber) || 1))
  const safePractice = Boolean(isPractice)

  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('questions')
      .select('*')
      .eq('period', safePeriod)
      .eq('is_practice', safePractice)
      .eq('question_number', safeNumber)
      .maybeSingle()
    if (error) throw error
    return data
      ? {
          ...(data as Question),
          is_practice: Boolean((data as Question).is_practice),
          question_type:
            (data as Question).question_type === 'video' ? 'video' : 'normal',
        }
      : null
  }
  const store = readDemoStore()
  return (
    store.questions.find(
      (q) =>
        Number(q.period) === safePeriod &&
        Boolean(q.is_practice) === safePractice &&
        Number(q.question_number) === safeNumber,
    ) ?? null
  )
}

export async function upsertQuestion(input: {
  id?: string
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
}): Promise<Question> {
  const safeQuestionType: QuestionType =
    input.question_type === 'video' ? 'video' : 'normal'
  const payload = {
    period: Math.max(1, Math.round(input.period)),
    question_number: Math.max(1, Math.round(input.question_number)),
    is_practice: Boolean(input.is_practice),
    question_type: safeQuestionType,
    title: input.title.trim(),
    choice_a: input.choice_a.trim(),
    choice_b: input.choice_b.trim(),
    choice_c: input.choice_c.trim(),
    choice_d: input.choice_d.trim(),
    correct_answer: input.correct_answer,
    media_url: input.media_url?.trim() || null,
    media_type: input.media_url?.trim()
      ? safeQuestionType === 'video'
        ? ('video' as const)
        : input.media_type
      : ('none' as const),
    reveal_media_url: input.reveal_media_url?.trim() || null,
    reveal_media_type: input.reveal_media_url?.trim() ? input.reveal_media_type : 'none',
  }

  if (isSupabaseConfigured && supabase) {
    const query = input.id
      ? supabase.from('questions').update(payload).eq('id', input.id).select().single()
      : supabase
          .from('questions')
          .upsert(payload, { onConflict: 'period,is_practice,question_number' })
          .select()
          .single()
    const { data, error } = await query
    if (error) throw error
    await broadcastSupabaseSignal({ type: 'questions_updated' })
    return data as Question
  }

  const store = readDemoStore()
  const now = new Date().toISOString()
  let saved: Question
  const byIdIdx = input.id ? store.questions.findIndex((q) => q.id === input.id) : -1
  const byNumIdx = store.questions.findIndex(
    (q) =>
      Number(q.period) === payload.period &&
      Boolean(q.is_practice) === payload.is_practice &&
      Number(q.question_number) === payload.question_number,
  )

  if (byIdIdx >= 0) {
    saved = { ...store.questions[byIdIdx], ...payload }
    store.questions[byIdIdx] = saved
  } else if (byNumIdx >= 0) {
    saved = { ...store.questions[byNumIdx], ...payload }
    store.questions[byNumIdx] = saved
  } else {
    saved = {
      id: crypto.randomUUID(),
      ...payload,
      created_at: now,
    }
    store.questions.push(saved)
  }

  writeDemoStore(store)
  emitDemoSignal({ type: 'questions_updated' })
  return saved
}

export async function deleteQuestion(id: string): Promise<void> {
  if (isSupabaseConfigured && supabase) {
    const { error } = await supabase.from('questions').delete().eq('id', id)
    if (error) throw error
    await broadcastSupabaseSignal({ type: 'questions_updated' })
    return
  }

  const store = readDemoStore()
  store.questions = store.questions.filter((q) => q.id !== id)
  writeDemoStore(store)
  emitDemoSignal({ type: 'questions_updated' })
}

export async function uploadQuizMedia(
  file: File,
): Promise<{ url: string; mediaType: 'image' | 'video' }> {
  const lowerName = file.name.toLowerCase()
  const isVideo =
    file.type.startsWith('video/') ||
    lowerName.endsWith('.mp4') ||
    lowerName.endsWith('.mov')
  const mediaType: 'image' | 'video' = isVideo ? 'video' : 'image'

  if (isSupabaseConfigured && supabase) {
    const ext = lowerName.split('.').pop() || (isVideo ? 'mp4' : 'png')
    const filePath = `questions/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`

    const { error: uploadError } = await supabase.storage
      .from(STORAGE_BUCKET)
      .upload(filePath, file, {
        cacheControl: '3600',
        upsert: false,
        contentType: file.type || undefined,
      })
    if (uploadError) {
      throw new Error(
        `Storage アップロード失敗: ${uploadError.message}（quiz-media バケットと RLS ポリシーを確認してください）`,
      )
    }

    const { data } = supabase.storage.from(STORAGE_BUCKET).getPublicUrl(filePath)
    return { url: data.publicUrl, mediaType }
  }

  // デモモード用フォールバック（小容量画像のみ DataURL 変換）
  if (file.size > 2 * 1024 * 1024) {
    throw new Error(
      'DEMO SYNC 中のため 2MB を超える動画・画像は保存できません。Supabase に接続してください。',
    )
  }
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('ファイルの読み込みに失敗しました'))
    reader.readAsDataURL(file)
  })
  return { url, mediaType }
}

export async function fetchParticipants(): Promise<Participant[]> {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('participants')
      .select('*')
      .order('created_at', { ascending: true })
    if (error) throw error
    return (data ?? []) as Participant[]
  }
  return readDemoStore().participants
}

export async function fetchAllAnswers(): Promise<Answer[]> {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('answers')
      .select('*')
      .order('answered_at', { ascending: true })
    if (error) throw error
    return (data ?? []) as Answer[]
  }
  return readDemoStore().answers
}

export async function fetchParticipantByToken(clientToken: string): Promise<Participant | null> {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('participants')
      .select('*')
      .eq('client_token', clientToken)
      .maybeSingle()
    if (error) throw error
    return data as Participant | null
  }
  const store = readDemoStore()
  return store.participants.find((p) => p.client_token === clientToken) ?? null
}

export async function registerParticipant(
  nickname: string,
  clientToken: string,
): Promise<Participant> {
  const cleanName = nickname.trim().slice(0, 24)
  if (!cleanName) {
    throw new Error('ニックネームを入力してください')
  }

  if (isSupabaseConfigured && supabase) {
    const existing = await fetchParticipantByToken(clientToken)
    if (existing) {
      if (existing.nickname !== cleanName) {
        const { data, error } = await supabase
          .from('participants')
          .update({ nickname: cleanName })
          .eq('id', existing.id)
          .select()
          .single()
        if (error) throw error
        await broadcastSupabaseSignal({ type: 'participant_joined', participantId: existing.id })
        return data as Participant
      }
      return existing
    }

    const { data, error } = await supabase
      .from('participants')
      .insert({ nickname: cleanName, client_token: clientToken })
      .select()
      .single()
    if (error) throw error
    const participant = data as Participant
    await broadcastSupabaseSignal({ type: 'participant_joined', participantId: participant.id })
    return participant
  }

  const store = readDemoStore()
  const idx = store.participants.findIndex((p) => p.client_token === clientToken)
  if (idx >= 0) {
    store.participants[idx] = { ...store.participants[idx], nickname: cleanName }
    writeDemoStore(store)
    emitDemoSignal({ type: 'participant_joined', participantId: store.participants[idx].id })
    return store.participants[idx]
  }
  const created: Participant = {
    id: crypto.randomUUID(),
    nickname: cleanName,
    client_token: clientToken,
    created_at: new Date().toISOString(),
  }
  store.participants.push(created)
  writeDemoStore(store)
  emitDemoSignal({ type: 'participant_joined', participantId: created.id })
  return created
}

export async function fetchParticipantQuestionAnswer(
  participantId: string,
  questionId: string,
): Promise<Answer | null> {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('answers')
      .select('*')
      .eq('participant_id', participantId)
      .eq('question_id', questionId)
      .maybeSingle()
    if (error) throw error
    return data as Answer | null
  }
  const store = readDemoStore()
  return (
    store.answers.find(
      (a) => a.participant_id === participantId && a.question_id === questionId,
    ) ?? null
  )
}

export async function fetchParticipantPeriodCorrectCount(
  participantId: string,
  period: number,
): Promise<number> {
  if (isSupabaseConfigured && supabase) {
    const { count, error } = await supabase
      .from('answers')
      .select('*', { count: 'exact', head: true })
      .eq('participant_id', participantId)
      .eq('period', period)
      .eq('is_correct', true)
      .eq('is_practice', false)
    if (error) throw error
    return count ?? 0
  }
  const store = readDemoStore()
  return store.answers.filter(
    (a) =>
      a.participant_id === participantId &&
      a.period === period &&
      a.is_correct === true &&
      !a.is_practice,
  ).length
}

export async function submitAnswer(params: {
  participantId: string
  period: number
  questionId: string
  questionNumber: number
  isPractice?: boolean
  choice: Choice
  responseTimeMs: number
}): Promise<Answer> {
  const safeTime = Math.max(1, Math.min(600000, Math.round(params.responseTimeMs)))
  const safePractice = Boolean(params.isPractice)

  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('answers')
      .insert({
        participant_id: params.participantId,
        period: params.period,
        question_id: params.questionId,
        question_number: params.questionNumber,
        is_practice: safePractice,
        choice: params.choice,
        response_time_ms: safeTime,
      })
      .select()
      .single()

    if (error) {
      if (error.code === '23505') {
        const existing = await fetchParticipantQuestionAnswer(
          params.participantId,
          params.questionId,
        )
        if (existing) return existing
      }
      throw error
    }

    await broadcastSupabaseSignal({
      type: 'answer_submitted',
      questionId: params.questionId,
      participantId: params.participantId,
    })
    return data as Answer
  }

  const store = readDemoStore()
  const existing = store.answers.find(
    (a) =>
      a.participant_id === params.participantId && a.question_id === params.questionId,
  )
  if (existing) return existing

  const created: Answer = {
    id: crypto.randomUUID(),
    participant_id: params.participantId,
    period: params.period,
    question_id: params.questionId,
    question_number: params.questionNumber,
    is_practice: safePractice,
    choice: params.choice,
    response_time_ms: safeTime,
    is_correct: null,
    answered_at: new Date().toISOString(),
  }
  store.answers.push(created)
  writeDemoStore(store)
  emitDemoSignal({
    type: 'answer_submitted',
    questionId: params.questionId,
    participantId: params.participantId,
  })
  return created
}

async function patchGameState(
  patch: Partial<GameState>,
  signalType: RealtimeSignal['type'] = 'state_update',
): Promise<GameState> {
  const updatedAt = new Date(getSyncedNowMs()).toISOString()

  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('game_state')
      .update({ ...patch, updated_at: updatedAt })
      .eq('id', 1)
      .select()
      .single()
    if (error) throw error
    const nextState = normalizeGameState(data as Partial<GameState>)
    const startedAtMs = nextState.thinking_started_at
      ? new Date(nextState.thinking_started_at).getTime()
      : undefined
    await broadcastSupabaseSignal({
      type: signalType,
      gameState: nextState,
      questionId: nextState.question_id,
      startedAtMs,
      durationSec: nextState.thinking_duration_sec,
      serverSynced: serverClockSynced,
      sentAtMs: getSyncedNowMs(),
    })
    return nextState
  }

  const store = readDemoStore()
  store.gameState = {
    ...store.gameState,
    ...patch,
    updated_at: updatedAt,
  }
  writeDemoStore(store)
  const startedAtMs = store.gameState.thinking_started_at
    ? new Date(store.gameState.thinking_started_at).getTime()
    : undefined
  emitDemoSignal({
    type: signalType,
    gameState: store.gameState,
    questionId: store.gameState.question_id,
    startedAtMs,
    durationSec: store.gameState.thinking_duration_sec,
    serverSynced: false,
    sentAtMs: Date.now(),
  })
  return store.gameState
}

export async function updateEventSettings(patch: {
  event_title?: string
  thinking_duration_sec?: number
  question_title?: string
}): Promise<GameState> {
  return patchGameState(patch, 'state_update')
}

export async function setWaitingState(options?: {
  clearLoadedQuestion?: boolean
}): Promise<GameState> {
  if (options?.clearLoadedQuestion) {
    return patchGameState(
      {
        status: 'waiting',
        correct_choice: null,
        thinking_started_at: null,
        is_practice: false,
        question_type: 'normal',
        question_title: '',
        choice_a: '',
        choice_b: '',
        choice_c: '',
        choice_d: '',
        preset_correct_answer: null,
        media_url: null,
        media_type: 'none',
        reveal_media_url: null,
        reveal_media_type: 'none',
        revealed_rank: 11,
      },
      'state_update',
    )
  }
  return patchGameState(
    {
      status: 'waiting',
      correct_choice: null,
      thinking_started_at: null,
      revealed_rank: 11,
    },
    'state_update',
  )
}

/** 指定ピリオド・問題番号の事前登録問題を取得し、game_state 更新用パッチを組み立てる共通ヘルパー */
async function resolveQuestionStagePatch(params: {
  period: number
  questionNumber: number
  isPractice?: boolean
  manualTitle?: string
  fallbackPreset?: Question | null
  currentState?: GameState
}): Promise<{
  patch: Pick<
    GameState,
    | 'current_period'
    | 'current_question_number'
    | 'is_practice'
    | 'question_type'
    | 'question_id'
    | 'question_title'
    | 'choice_a'
    | 'choice_b'
    | 'choice_c'
    | 'choice_d'
    | 'preset_correct_answer'
    | 'media_url'
    | 'media_type'
    | 'reveal_media_url'
    | 'reveal_media_type'
  >
  loadedQuestion: Question | null
  lookupFailed: boolean
}> {
  const current = params.currentState ?? (await fetchGameState())
  const safePeriod = Math.max(1, Math.round(Number(params.period) || 1))
  const safeNum = Math.max(1, Math.round(Number(params.questionNumber) || 1))
  const safePractice = Boolean(params.isPractice)

  let preset: Question | null = null
  let lookupFailed = false
  try {
    preset = await fetchQuestionByPeriodAndNumber(safePeriod, safeNum, safePractice)
  } catch (err) {
    lookupFailed = true
    console.warn(
      `[Quiz] P${safePeriod}-${safePractice ? '練習' : 'Q'}${safeNum} の事前登録問題取得に失敗したためフォールバックします:`,
      err,
    )
    if (
      params.fallbackPreset &&
      Number(params.fallbackPreset.period) === safePeriod &&
      Boolean(params.fallbackPreset.is_practice) === safePractice &&
      Number(params.fallbackPreset.question_number) === safeNum
    ) {
      preset = params.fallbackPreset
    }
  }

  if (!preset && !lookupFailed && params.fallbackPreset) {
    const fb = params.fallbackPreset
    if (
      Number(fb.period) === safePeriod &&
      Boolean(fb.is_practice) === safePractice &&
      Number(fb.question_number) === safeNum
    ) {
      preset = fb
    }
  }

  const numberChanged =
    safeNum !== Number(current.current_question_number) ||
    safePeriod !== Number(current.current_period) ||
    safePractice !== Boolean(current.is_practice)
  const manualTitle = (params.manualTitle ?? '').trim()

  const patch = preset
    ? {
        current_period: safePeriod,
        current_question_number: safeNum,
        is_practice: safePractice,
        question_type: preset.question_type === 'video' ? ('video' as const) : ('normal' as const),
        question_id: crypto.randomUUID(),
        question_title: manualTitle || preset.title || '',
        choice_a: preset.choice_a ?? '',
        choice_b: preset.choice_b ?? '',
        choice_c: preset.choice_c ?? '',
        choice_d: preset.choice_d ?? '',
        preset_correct_answer: preset.correct_answer ?? null,
        media_url: preset.media_url ?? null,
        media_type: preset.media_type ?? ('none' as const),
        reveal_media_url: preset.reveal_media_url ?? null,
        reveal_media_type: preset.reveal_media_type ?? ('none' as const),
      }
    : {
        current_period: safePeriod,
        current_question_number: safeNum,
        is_practice: safePractice,
        question_type: numberChanged ? ('normal' as const) : current.question_type,
        question_id: crypto.randomUUID(),
        question_title: manualTitle || (numberChanged ? '' : current.question_title),
        choice_a: numberChanged ? '' : current.choice_a,
        choice_b: numberChanged ? '' : current.choice_b,
        choice_c: numberChanged ? '' : current.choice_c,
        choice_d: numberChanged ? '' : current.choice_d,
        preset_correct_answer: numberChanged ? null : current.preset_correct_answer,
        media_url: numberChanged ? null : current.media_url,
        media_type: numberChanged ? ('none' as const) : current.media_type,
        reveal_media_url: numberChanged ? null : current.reveal_media_url,
        reveal_media_type: numberChanged ? ('none' as const) : current.reveal_media_type,
      }

  return { patch, loadedQuestion: preset, lookupFailed }
}

/** 映像問題用：出題用映像のみを再生する導入フェーズ（問題文・選択肢は非表示）へ移行 */
export async function startVideoIntroPhase(params: {
  period: number
  questionNumber: number
  isPractice?: boolean
  fallbackPreset?: Question | null
}): Promise<{ gameState: GameState; loadedQuestion: Question | null }> {
  const { patch, loadedQuestion } = await resolveQuestionStagePatch({
    period: params.period,
    questionNumber: params.questionNumber,
    isPractice: params.isPractice,
    fallbackPreset: params.fallbackPreset,
  })

  const nextState = await patchGameState(
    {
      ...patch,
      status: 'video_intro',
      thinking_started_at: null,
      correct_choice: null,
      revealed_rank: 11,
    },
    'state_update',
  )
  return { gameState: nextState, loadedQuestion }
}

/** 指定ピリオド・問題番号の登録済み問題を game_state に読み込んで待機状態にする */
export async function loadQuestionToStage(params: {
  period: number
  questionNumber: number
  isPractice?: boolean
}): Promise<{ gameState: GameState; loadedQuestion: Question | null }> {
  const { patch, loadedQuestion } = await resolveQuestionStagePatch({
    period: params.period,
    questionNumber: params.questionNumber,
    isPractice: params.isPractice,
  })

  const nextState = await patchGameState(
    {
      ...patch,
      status: 'waiting',
      thinking_started_at: null,
      correct_choice: null,
      revealed_rank: 11,
    },
    'state_update',
  )
  return { gameState: nextState, loadedQuestion }
}

/** 次の問題準備 (+1) ＆ DB登録問題自動読込（練習問題中なら本番第1問へ進む） */
export async function prepareNextQuestion(): Promise<{
  gameState: GameState
  loadedQuestion: Question | null
}> {
  const current = await fetchGameState()
  if (current.is_practice) {
    return loadQuestionToStage({
      period: Number(current.current_period),
      questionNumber: 1,
      isPractice: false,
    })
  }
  return loadQuestionToStage({
    period: Number(current.current_period),
    questionNumber: Number(current.current_question_number) + 1,
    isPractice: false,
  })
}

export async function startThinkingTime(options: {
  durationSec: number
  period?: number
  questionNumber: number
  isPractice?: boolean
  questionTitle: string
  fallbackPreset?: Question | null
}): Promise<{
  gameState: GameState
  loadedQuestion: Question | null
  lookupFailed: boolean
}> {
  const current = await fetchGameState()
  const targetPeriod = Number(options.period ?? current.current_period) || 1
  const safeDuration = Math.max(
    3,
    Math.min(120, Math.round(Number(options.durationSec) || 10)),
  )

  // 「読込」ボタンと同一の共通ロジックで事前登録問題を解決（先にDB読込を完了させる）
  const { patch, loadedQuestion, lookupFailed } = await resolveQuestionStagePatch({
    period: targetPeriod,
    questionNumber: options.questionNumber,
    isPractice: options.isPractice,
    manualTitle: options.questionTitle,
    fallbackPreset: options.fallbackPreset,
    currentState: current,
  })

  if (!serverClockSynced) {
    await syncServerClockOffset()
  }

  // DB読込完了後、更新・ブロードキャスト直前のサーバー基準時刻を thinking_started_at として確定する
  const nowMs = getSyncedNowMs()
  const nowIso = new Date(nowMs).toISOString()
  const remainingSecAtSend = Math.max(
    0,
    Math.ceil((nowMs + safeDuration * 1000 - nowMs) / 1000),
  )
  console.log('[Quiz][startThinkingTime] 送信:', {
    device_now: Date.now(),
    synced_now: nowMs,
    started_at: nowIso,
    durationSec: safeDuration,
    remainingSec: remainingSecAtSend,
    serverClockSynced,
    serverClockOffsetMs,
  })

  const nextState = await patchGameState(
    {
      ...patch,
      status: 'thinking',
      thinking_duration_sec: safeDuration,
      thinking_started_at: nowIso,
      correct_choice: null,
      revealed_rank: 11,
    },
    'question_start',
  )

  return { gameState: nextState, loadedQuestion, lookupFailed }
}

/** 回答受付終了（集計非公開状態へ） */
export async function closeThinkingToClosed(): Promise<GameState> {
  return patchGameState(
    {
      status: 'closed',
      correct_choice: null,
    },
    'state_update',
  )
}

/** アンサーチェック（選択肢A〜Dの回答分布を公開・正解はまだ非表示） */
export async function openAnswerCheck(): Promise<GameState> {
  return patchGameState(
    {
      status: 'answercheck',
      correct_choice: null,
    },
    'state_update',
  )
}

export async function revealCorrectChoice(
  questionId: string,
  correctChoice: Choice,
): Promise<GameState> {
  if (isSupabaseConfigured && supabase) {
    const { error } = await supabase.rpc('judge_question_answers', {
      p_question_id: questionId,
      p_correct_choice: correctChoice,
    })
    if (error) throw error
    return patchGameState(
      {
        status: 'reveal',
        correct_choice: correctChoice,
      },
      'state_update',
    )
  }

  const store = readDemoStore()
  store.gameState = {
    ...store.gameState,
    status: 'reveal',
    correct_choice: correctChoice,
    updated_at: new Date().toISOString(),
  }
  store.answers = store.answers.map((a) =>
    a.question_id === questionId ? { ...a, is_correct: a.choice === correctChoice } : a,
  )
  writeDemoStore(store)
  emitDemoSignal({
    type: 'state_update',
    gameState: store.gameState,
    questionId,
    sentAtMs: Date.now(),
  })
  return store.gameState
}

export async function sendVideoControl(action: VideoAction): Promise<void> {
  const signal: RealtimeSignal = {
    type: 'video_control',
    videoAction: action,
    sentAtMs: Date.now(),
  }
  if (isSupabaseConfigured && supabase) {
    await broadcastSupabaseSignal(signal)
    return
  }
  emitDemoSignal(signal)
}

export async function setRankingStatus(
  status: Extract<GameStatus, 'period_ranking' | 'overall_ranking'>,
  initialRevealedRank = 11,
): Promise<GameState> {
  return patchGameState(
    {
      status,
      revealed_rank: initialRevealedRank,
    },
    'state_update',
  )
}

export async function setRevealedRank(revealedRank: number): Promise<GameState> {
  const clamped = Math.max(1, Math.min(11, revealedRank))
  return patchGameState({ revealed_rank: clamped }, 'state_update')
}

export async function advanceToNextPeriod(): Promise<GameState> {
  const current = await fetchGameState()
  const nextPeriod = current.current_period + 1
  return patchGameState(
    {
      status: 'waiting',
      current_period: nextPeriod,
      current_question_number: 1,
      is_practice: false,
      question_type: 'normal',
      question_id: crypto.randomUUID(),
      question_title: '',
      choice_a: '',
      choice_b: '',
      choice_c: '',
      choice_d: '',
      preset_correct_answer: null,
      media_url: null,
      media_type: 'none',
      reveal_media_url: null,
      reveal_media_type: 'none',
      thinking_started_at: null,
      correct_choice: null,
      revealed_rank: 11,
    },
    'state_update',
  )
}

export async function resetQuizAll(clearParticipants: boolean): Promise<GameState> {
  if (isSupabaseConfigured && supabase) {
    const { error: rpcError } = await supabase.rpc('reset_quiz_data', {
      p_clear_participants: clearParticipants,
    })

    if (rpcError) {
      // RPC が未作成・pg_safeupdate 等で失敗した場合は直接 DELETE + UPDATE を試みる
      const { error: ansDelErr } = await supabase
        .from('answers')
        .delete()
        .not('id', 'is', null)
      if (ansDelErr) throw ansDelErr

      if (clearParticipants) {
        const { error: partDelErr } = await supabase
          .from('participants')
          .delete()
          .not('id', 'is', null)
        if (partDelErr) throw partDelErr
      }

      const { error: gsUpdErr } = await supabase
        .from('game_state')
        .update({
          status: 'waiting',
          current_period: 1,
          current_question_number: 1,
          is_practice: false,
          question_type: 'normal',
          question_id: crypto.randomUUID(),
          question_title: '',
          choice_a: '',
          choice_b: '',
          choice_c: '',
          choice_d: '',
          preset_correct_answer: null,
          media_url: null,
          media_type: 'none',
          reveal_media_url: null,
          reveal_media_type: 'none',
          thinking_started_at: null,
          correct_choice: null,
          revealed_rank: 11,
          updated_at: new Date().toISOString(),
        })
        .eq('id', 1)
      if (gsUpdErr) throw gsUpdErr
    }

    if (clearParticipants) {
      const { count } = await supabase
        .from('participants')
        .select('*', { count: 'exact', head: true })
      if ((count ?? 0) > 0) {
        await supabase.from('participants').delete().not('id', 'is', null)
        const { count: afterCount } = await supabase
          .from('participants')
          .select('*', { count: 'exact', head: true })
        if ((afterCount ?? 0) > 0) {
          throw new Error(
            '参加者の削除が RLS により拒否されました。Supabase の SQL Editor で participants の DELETE ポリシーを追加してください。',
          )
        }
      }
    }

    const fresh = await fetchGameState()
    await broadcastSupabaseSignal({
      type: 'data_reset',
      gameState: fresh,
      sentAtMs: Date.now(),
    })
    return fresh
  }

  const store = readDemoStore()
  const prevTitle = store.gameState.event_title
  const prevDuration = store.gameState.thinking_duration_sec
  store.answers = []
  if (clearParticipants) {
    store.participants = []
  }
  store.gameState = {
    ...createInitialGameState(),
    event_title: prevTitle,
    thinking_duration_sec: prevDuration,
  }
  writeDemoStore(store)
  emitDemoSignal({
    type: 'data_reset',
    gameState: store.gameState,
    sentAtMs: Date.now(),
  })
  return store.gameState
}
