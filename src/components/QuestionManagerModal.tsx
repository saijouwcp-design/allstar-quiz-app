import { useMemo, useRef, useState } from 'react'
import {
  CheckCircle2,
  Film,
  Image as ImageIcon,
  ListPlus,
  Loader2,
  Play,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import {
  deleteQuestion,
  loadQuestionToStage,
  uploadQuizMedia,
  upsertQuestion,
} from '../lib/quizService'
import { CHOICES } from '../lib/ranking'
import { isSupabaseConfigured } from '../lib/supabase'
import type { Choice, MediaType, Question, QuestionType } from '../types/quiz'

interface QuestionManagerModalProps {
  open: boolean
  onClose: () => void
  questions: Question[]
  currentPeriod: number
  onQuestionLoaded?: () => void
  onQuestionsChanged?: () => void
}

interface FormState {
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
  media_url: string
  media_type: MediaType
  reveal_media_url: string
  reveal_media_type: MediaType
}

function createEmptyForm(
  period: number,
  nextNumber: number,
  isPractice = false,
): FormState {
  return {
    period,
    question_number: nextNumber,
    is_practice: isPractice,
    question_type: 'normal',
    title: '',
    choice_a: '',
    choice_b: '',
    choice_c: '',
    choice_d: '',
    correct_answer: null,
    media_url: '',
    media_type: 'none',
    reveal_media_url: '',
    reveal_media_type: 'none',
  }
}

interface MediaFieldSectionProps {
  title: string
  accentClass: string
  borderClass: string
  mediaUrl: string
  mediaType: MediaType
  uploading: boolean
  onUploadFile: (file: File) => Promise<void>
  onChangeMediaUrl: (url: string) => void
  onChangeMediaType: (type: MediaType) => void
  onClear: () => void
}

function MediaFieldSection({
  title,
  accentClass,
  borderClass,
  mediaUrl,
  mediaType,
  uploading,
  onUploadFile,
  onChangeMediaUrl,
  onChangeMediaType,
  onClear,
}: MediaFieldSectionProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      await onUploadFile(file)
    } finally {
      if (inputRef.current) {
        inputRef.current.value = ''
      }
    }
  }

  return (
    <div className={`rounded-2xl border ${borderClass} bg-slate-900/70 p-4`}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <label className={`text-xs font-black ${accentClass}`}>{title}</label>
        {mediaUrl && (
          <button
            type="button"
            onClick={onClear}
            className="cursor-pointer text-xs font-bold text-rose-400 hover:underline"
          >
            メディアを解除
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/gif,image/webp,video/mp4,video/quicktime,.mov,.mp4,.jpg,.jpeg,.png,.gif"
          onChange={(e) => void handleFile(e)}
          className="hidden"
        />
        <button
          type="button"
          disabled={uploading}
          onClick={() => inputRef.current?.click()}
          className="flex cursor-pointer items-center gap-2 rounded-xl border border-cyan-400/50 bg-cyan-500/15 px-4 py-2 text-xs font-black text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
        >
          {uploading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Upload className="h-4 w-4" />
          )}
          {uploading ? 'アップロード中...' : '画像 / 動画ファイルを選択してアップロード'}
        </button>
        <span className="text-[11px] text-slate-400">
          対応形式: jpg / png / gif / mp4 / mov
        </span>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-4">
        <select
          value={mediaType}
          onChange={(e) => onChangeMediaType(e.target.value as MediaType)}
          className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-bold text-white outline-none"
        >
          <option value="none">メディアなし</option>
          <option value="image">画像 (image)</option>
          <option value="video">動画 (video)</option>
        </select>
        <input
          type="text"
          placeholder="メディアURL（アップロード後に自動入力 / 直接入力可）"
          value={mediaUrl}
          onChange={(e) => onChangeMediaUrl(e.target.value)}
          className="sm:col-span-3 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 placeholder-slate-500 outline-none focus:border-cyan-400"
        />
      </div>

      {mediaUrl && mediaType === 'image' && (
        <div className="mt-3 overflow-hidden rounded-xl border border-slate-700 bg-black p-2">
          <img
            src={mediaUrl}
            alt="プレビュー"
            className="mx-auto max-h-44 rounded-lg object-contain"
          />
        </div>
      )}
      {mediaUrl && mediaType === 'video' && (
        <div className="mt-3 overflow-hidden rounded-xl border border-slate-700 bg-black p-2">
          <video
            src={mediaUrl}
            controls
            className="mx-auto max-h-44 w-full rounded-lg"
          />
        </div>
      )}
    </div>
  )
}

export function QuestionManagerModal({
  open,
  onClose,
  questions,
  currentPeriod,
  onQuestionLoaded,
  onQuestionsChanged,
}: QuestionManagerModalProps) {
  const [filterPeriod, setFilterPeriod] = useState<number | 'all'>('all')
  const [form, setForm] = useState<FormState>(() => {
    const maxNum = questions
      .filter((q) => Number(q.period) === currentPeriod && !q.is_practice)
      .reduce((acc, q) => Math.max(acc, Number(q.question_number)), 0)
    return createEmptyForm(currentPeriod, maxNum + 1, false)
  })
  const [saving, setSaving] = useState(false)
  const [uploadingTarget, setUploadingTarget] = useState<'question' | 'reveal' | null>(null)
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)

  const periodOptions = useMemo(() => {
    const set = new Set<number>([1, 2, 3, currentPeriod])
    questions.forEach((q) => set.add(q.period))
    return Array.from(set).sort((a, b) => a - b)
  }, [currentPeriod, questions])

  const filteredQuestions = useMemo(() => {
    const list =
      filterPeriod === 'all'
        ? questions
        : questions.filter((q) => Number(q.period) === filterPeriod)
    return [...list].sort(
      (a, b) =>
        a.period - b.period ||
        (Boolean(a.is_practice) === Boolean(b.is_practice)
          ? a.question_number - b.question_number
          : a.is_practice
            ? -1
            : 1),
    )
  }, [filterPeriod, questions])

  if (!open) return null

  const getNextNumber = (targetPeriod: number, isPractice: boolean) => {
    const maxNum = questions
      .filter(
        (q) =>
          Number(q.period) === targetPeriod &&
          Boolean(q.is_practice) === isPractice,
      )
      .reduce((acc, q) => Math.max(acc, Number(q.question_number)), 0)
    return maxNum + 1
  }

  const resetToNew = (targetPeriod = form.period, isPractice = false) => {
    setForm(createEmptyForm(targetPeriod, getNextNumber(targetPeriod, isPractice), isPractice))
    setFeedback(null)
  }

  const startEdit = (q: Question) => {
    setForm({
      id: q.id,
      period: q.period,
      question_number: q.question_number,
      is_practice: Boolean(q.is_practice),
      question_type: q.question_type === 'video' ? 'video' : 'normal',
      title: q.title,
      choice_a: q.choice_a,
      choice_b: q.choice_b,
      choice_c: q.choice_c,
      choice_d: q.choice_d,
      correct_answer: q.correct_answer,
      media_url: q.media_url ?? '',
      media_type: q.media_type ?? 'none',
      reveal_media_url: q.reveal_media_url ?? '',
      reveal_media_type: q.reveal_media_type ?? 'none',
    })
    setFeedback(null)
  }

  const handleUploadMedia = async (target: 'question' | 'reveal', file: File) => {
    setUploadingTarget(target)
    setFeedback(null)
    try {
      const result = await uploadQuizMedia(file)
      if (target === 'question') {
        setForm((prev) => ({
          ...prev,
          media_url: result.url,
          media_type: prev.question_type === 'video' ? 'video' : result.mediaType,
        }))
      } else {
        setForm((prev) => ({
          ...prev,
          reveal_media_url: result.url,
          reveal_media_type: result.mediaType,
        }))
      }
      setFeedback({
        type: 'ok',
        text: `${target === 'reveal' ? '正解発表用' : '出題用'}${
          result.mediaType === 'video' ? '動画' : '画像'
        }をアップロードしました！`,
      })
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'アップロードに失敗しました',
      })
    } finally {
      setUploadingTarget(null)
    }
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (saving || uploadingTarget !== null) return
    if (!form.title.trim()) {
      setFeedback({ type: 'err', text: '問題文を入力してください' })
      return
    }
    setSaving(true)
    setFeedback(null)
    try {
      await upsertQuestion({
        id: form.id,
        period: form.period,
        question_number: form.question_number,
        is_practice: form.is_practice,
        question_type: form.question_type,
        title: form.title,
        choice_a: form.choice_a,
        choice_b: form.choice_b,
        choice_c: form.choice_c,
        choice_d: form.choice_d,
        correct_answer: form.correct_answer,
        media_url: form.media_url.trim() || null,
        media_type: form.media_url.trim()
          ? form.question_type === 'video'
            ? 'video'
            : form.media_type
          : 'none',
        reveal_media_url: form.reveal_media_url.trim() || null,
        reveal_media_type: form.reveal_media_url.trim() ? form.reveal_media_type : 'none',
      })
      onQuestionsChanged?.()
      const nextNum = form.id
        ? getNextNumber(form.period, false)
        : form.is_practice
          ? 1
          : form.question_number + 1
      setForm(createEmptyForm(form.period, nextNum, false))
      setFeedback({ type: 'ok', text: '問題を保存しました！' })
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '保存に失敗しました',
      })
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (q: Question) => {
    try {
      await deleteQuestion(q.id)
      onQuestionsChanged?.()
      if (form.id === q.id) {
        resetToNew(q.period)
      }
      setFeedback({ type: 'ok', text: `P${q.period} 第${q.question_number}問を削除しました` })
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '削除に失敗しました',
      })
    }
  }

  const handleLoadToStage = async (q: Question) => {
    try {
      await loadQuestionToStage({
        period: q.period,
        questionNumber: q.question_number,
        isPractice: Boolean(q.is_practice),
      })
      onQuestionLoaded?.()
      onClose()
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'ステージへの読込に失敗しました',
      })
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <div className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl border-2 border-amber-400/50 bg-slate-950 text-white shadow-[0_0_80px_rgba(0,0,0,0.9)]">
        {/* ヘッダー */}
        <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/90 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-400/20 text-amber-300">
              <ListPlus className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-gold-gradient text-lg font-black">
                問題リスト管理（プリセット＆メディア）
              </h2>
              <p className="text-xs text-slate-400">
                登録済み {questions.length} 問 / ストレージ:{' '}
                {isSupabaseConfigured ? 'Supabase Storage (quiz-media)' : 'DEMOモード'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-xl border border-slate-700 bg-slate-800 p-2 text-slate-300 hover:border-amber-400 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* コンテンツ 2カラム */}
        <div className="grid flex-1 overflow-y-auto lg:grid-cols-12">
          {/* 左：一覧 */}
          <div className="flex flex-col border-b border-slate-800 p-5 lg:col-span-5 lg:border-r lg:border-b-0">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setFilterPeriod('all')}
                  className={`cursor-pointer rounded-lg px-2.5 py-1 text-xs font-bold ${
                    filterPeriod === 'all'
                      ? 'bg-amber-400 text-slate-950'
                      : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  すべて
                </button>
                {periodOptions.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setFilterPeriod(p)}
                    className={`cursor-pointer rounded-lg px-2.5 py-1 text-xs font-bold ${
                      filterPeriod === p
                        ? 'bg-cyan-400 text-slate-950'
                        : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    P{p}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => resetToNew(filterPeriod === 'all' ? currentPeriod : filterPeriod)}
                className="flex cursor-pointer items-center gap-1 rounded-lg border border-cyan-400/50 bg-cyan-500/15 px-2.5 py-1 text-xs font-black text-cyan-300 hover:bg-cyan-500/25"
              >
                <Plus className="h-3.5 w-3.5" />
                新規作成
              </button>
            </div>

            <div className="flex-1 space-y-2.5 overflow-y-auto pr-1">
              {filteredQuestions.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-800 py-12 text-center text-xs text-slate-500">
                  まだ問題が登録されていません。
                  <br />
                  右側のフォームから作成してください。
                </div>
              ) : (
                filteredQuestions.map((q) => {
                  const isEditing = form.id === q.id
                  return (
                    <div
                      key={q.id}
                      className={`rounded-2xl border p-3.5 transition ${
                        isEditing
                          ? 'border-amber-400 bg-amber-500/10'
                          : 'border-slate-800 bg-slate-900/80 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {q.is_practice ? (
                              <span className="rounded bg-fuchsia-500/25 px-2 py-0.5 font-mono-num text-[11px] font-black text-fuchsia-200">
                                P{q.period}-練習{q.question_number}
                              </span>
                            ) : (
                              <span className="rounded bg-amber-400/20 px-2 py-0.5 font-mono-num text-[11px] font-black text-amber-300">
                                P{q.period}-Q{q.question_number}
                              </span>
                            )}
                            <span
                              className={`rounded px-2 py-0.5 text-[11px] font-bold ${
                                q.correct_answer
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : 'bg-slate-800 text-slate-400'
                              }`}
                            >
                              {q.correct_answer
                                ? `正解: ${q.correct_answer}`
                                : '未設定（当日決定）'}
                            </span>
                            {q.question_type === 'video' && (
                              <span className="inline-flex items-center gap-1 rounded bg-indigo-500/25 px-1.5 py-0.5 text-[10px] font-bold text-indigo-200">
                                <Film className="h-3 w-3" />
                                映像問題
                              </span>
                            )}
                            {q.media_type === 'image' && q.media_url && (
                              <span className="inline-flex items-center gap-1 rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] font-bold text-cyan-300">
                                <ImageIcon className="h-3 w-3" />
                                画像
                              </span>
                            )}
                            {q.media_type === 'video' && q.media_url && (
                              <span className="inline-flex items-center gap-1 rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-bold text-rose-300">
                                <Film className="h-3 w-3" />
                                動画
                              </span>
                            )}
                            {q.reveal_media_type !== 'none' && q.reveal_media_url && (
                              <span className="inline-flex items-center gap-1 rounded bg-amber-500/25 px-1.5 py-0.5 text-[10px] font-bold text-amber-200">
                                <Sparkles className="h-3 w-3" />
                                正解{q.reveal_media_type === 'video' ? '動画' : '画像'}
                              </span>
                            )}
                          </div>

                          <p className="mt-1.5 line-clamp-2 text-sm font-bold text-white">
                            {q.title}
                          </p>
                        </div>
                      </div>

                      <div className="mt-3 flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleLoadToStage(q)}
                          className="flex cursor-pointer items-center gap-1 rounded-lg bg-cyan-500/20 px-2.5 py-1 text-[11px] font-black text-cyan-200 hover:bg-cyan-500/35"
                        >
                          <Play className="h-3 w-3" />
                          今すぐ読込
                        </button>
                        <button
                          type="button"
                          onClick={() => startEdit(q)}
                          className="cursor-pointer rounded-lg bg-slate-800 px-2.5 py-1 text-[11px] font-bold text-slate-200 hover:bg-slate-700"
                        >
                          編集
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(q)}
                          className="ml-auto flex cursor-pointer items-center gap-1 rounded-lg bg-rose-950/60 px-2 py-1 text-[11px] font-bold text-rose-300 hover:bg-rose-900/70"
                        >
                          <Trash2 className="h-3 w-3" />
                          削除
                        </button>
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>

          {/* 右：作成・編集フォーム */}
          <form onSubmit={handleSave} className="space-y-4 p-5 lg:col-span-7">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-black text-amber-300">
                {form.id ? '登録済み問題を編集' : '新しい問題を作成'}
              </h3>
              {form.id && (
                <button
                  type="button"
                  onClick={() => resetToNew(form.period)}
                  className="cursor-pointer text-xs font-bold text-slate-400 hover:text-white"
                >
                  新規作成モードに戻す
                </button>
              )}
            </div>

            {feedback && (
              <div
                className={`rounded-xl border px-3.5 py-2.5 text-xs font-bold ${
                  feedback.type === 'ok'
                    ? 'border-emerald-400/50 bg-emerald-950/60 text-emerald-200'
                    : 'border-rose-500/50 bg-rose-950/60 text-rose-200'
                }`}
              >
                {feedback.text}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-300">
                  ピリオド番号
                </label>
                <input
                  type="number"
                  min={1}
                  value={form.period}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      period: Math.max(1, Number(e.target.value) || 1),
                    }))
                  }
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 font-mono-num text-sm font-bold text-white outline-none focus:border-amber-400"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-300">
                  問題種別
                </label>
                <div className="grid grid-cols-2 gap-1 rounded-xl border border-slate-700 bg-slate-900 p-1">
                  <button
                    type="button"
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        is_practice: false,
                        question_number: prev.id
                          ? prev.question_number
                          : getNextNumber(prev.period, false),
                      }))
                    }
                    className={`cursor-pointer rounded-lg py-1.5 text-xs font-black transition ${
                      !form.is_practice
                        ? 'bg-amber-400 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    本番
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        is_practice: true,
                        question_number: prev.id
                          ? prev.question_number
                          : getNextNumber(prev.period, true),
                      }))
                    }
                    className={`cursor-pointer rounded-lg py-1.5 text-xs font-black transition ${
                      form.is_practice
                        ? 'bg-fuchsia-500 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    🧪 練習
                  </button>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-300">
                  {form.is_practice ? '練習問題番号' : '問題番号'}
                </label>
                <input
                  type="number"
                  min={1}
                  value={form.question_number}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      question_number: Math.max(1, Number(e.target.value) || 1),
                    }))
                  }
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 font-mono-num text-sm font-bold text-white outline-none focus:border-amber-400"
                />
              </div>
            </div>

            {/* 出題形式（通常問題 / 映像問題） */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/75 p-3">
              <label className="mb-1.5 block text-xs font-bold text-slate-300">
                出題形式
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setForm((prev) => ({ ...prev, question_type: 'normal' }))}
                  className={`cursor-pointer rounded-xl border py-2 text-xs font-black transition ${
                    form.question_type === 'normal'
                      ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                      : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-white'
                  }`}
                >
                  通常問題（即シンキングタイム可）
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setForm((prev) => ({
                      ...prev,
                      question_type: 'video',
                      media_type: prev.media_url.trim() ? 'video' : prev.media_type,
                    }))
                  }
                  className={`cursor-pointer rounded-xl border py-2 text-xs font-black transition ${
                    form.question_type === 'video'
                      ? 'border-indigo-400 bg-indigo-500/25 text-indigo-100 shadow-[0_0_20px_rgba(99,102,241,0.3)]'
                      : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-white'
                  }`}
                >
                  🎬 映像問題（先に映像のみ再生）
                </button>
              </div>
              {form.question_type === 'video' && (
                <p className="mt-2 text-[11px] leading-relaxed text-indigo-200/90">
                  ※ シンキングタイム開始前に「出題用映像」だけを /screen で再生します（問題文・選択肢はシンキングタイム開始まで非表示）。
                </p>
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-300">
                問題文
              </label>
              <textarea
                rows={2}
                required
                placeholder="例：次の動画を見て、このあと誰が勝つでしょうか？"
                value={form.title}
                onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
                className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-amber-400"
              />
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {(['A', 'B', 'C', 'D'] as const).map((letter) => {
                const key = `choice_${letter.toLowerCase()}` as
                  | 'choice_a'
                  | 'choice_b'
                  | 'choice_c'
                  | 'choice_d'
                return (
                  <div key={letter}>
                    <label className="mb-1 block text-xs font-bold text-slate-300">
                      選択肢 {letter}
                    </label>
                    <input
                      type="text"
                      placeholder={`選択肢 ${letter} の内容（任意）`}
                      value={form[key]}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, [key]: e.target.value }))
                      }
                      className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-400"
                    />
                  </div>
                )
              })}
            </div>

            {/* 正解設定 */}
            <div>
              <label className="mb-1.5 block text-xs font-bold text-slate-300">
                正解設定
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setForm((prev) => ({ ...prev, correct_answer: null }))}
                  className={`cursor-pointer rounded-xl border px-3 py-2 text-xs font-black transition ${
                    form.correct_answer === null
                      ? 'border-amber-400 bg-amber-500/25 text-amber-200'
                      : 'border-slate-700 bg-slate-900 text-slate-400'
                  }`}
                >
                  未設定（当日決定）
                </button>
                {CHOICES.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setForm((prev) => ({ ...prev, correct_answer: c }))}
                    className={`font-display cursor-pointer rounded-xl border px-4 py-2 text-sm font-black transition ${
                      form.correct_answer === c
                        ? 'border-emerald-400 bg-emerald-500/30 text-emerald-200'
                        : 'border-slate-700 bg-slate-900 text-slate-300'
                    }`}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>

            {/* 出題用メディア */}
            <MediaFieldSection
              title={
                form.question_type === 'video'
                  ? '出題用映像（シンキングタイム前に /screen で流す動画・必須推奨）'
                  : '出題用メディア添付（待機・シンキングタイム中に投影）'
              }
              accentClass={form.question_type === 'video' ? 'text-indigo-300' : 'text-cyan-300'}
              borderClass={form.question_type === 'video' ? 'border-indigo-400/40' : 'border-slate-800'}
              mediaUrl={form.media_url}
              mediaType={form.media_type}
              uploading={uploadingTarget === 'question'}
              onUploadFile={(file) => handleUploadMedia('question', file)}
              onChangeMediaType={(type) =>
                setForm((prev) => ({
                  ...prev,
                  media_type: prev.question_type === 'video' && type !== 'none' ? 'video' : type,
                }))
              }
              onChangeMediaUrl={(url) =>
                setForm((prev) => ({
                  ...prev,
                  media_url: url,
                  media_type: url.trim()
                    ? prev.question_type === 'video'
                      ? 'video'
                      : prev.media_type === 'none'
                        ? 'image'
                        : prev.media_type
                    : 'none',
                }))
              }
              onClear={() =>
                setForm((prev) => ({
                  ...prev,
                  media_url: '',
                  media_type: 'none',
                }))
              }
            />

            {/* 正解発表用メディア */}
            <MediaFieldSection
              title="正解発表用メディア（正解発表時に /screen で自動表示・動画自動再生）"
              accentClass="text-amber-300"
              borderClass="border-amber-400/35"
              mediaUrl={form.reveal_media_url}
              mediaType={form.reveal_media_type}
              uploading={uploadingTarget === 'reveal'}
              onUploadFile={(file) => handleUploadMedia('reveal', file)}
              onChangeMediaType={(type) =>
                setForm((prev) => ({ ...prev, reveal_media_type: type }))
              }
              onChangeMediaUrl={(url) =>
                setForm((prev) => ({
                  ...prev,
                  reveal_media_url: url,
                  reveal_media_type:
                    url.trim() && prev.reveal_media_type === 'none'
                      ? 'image'
                      : prev.reveal_media_type,
                }))
              }
              onClear={() =>
                setForm((prev) => ({
                  ...prev,
                  reveal_media_url: '',
                  reveal_media_type: 'none',
                }))
              }
            />

            <button
              type="submit"
              disabled={saving || uploadingTarget !== null}
              className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-amber-400 via-yellow-300 to-amber-500 py-3.5 text-sm font-black text-slate-950 shadow-[0_0_25px_rgba(251,191,36,0.4)] transition hover:brightness-110 disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" />
              {saving ? '保存中...' : form.id ? 'この内容で問題を更新' : '問題リストに登録する'}
            </button>
          </form>
        </div>
      </div>
    </div>
  )
}
