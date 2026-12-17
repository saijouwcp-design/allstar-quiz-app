import type { Answer, Choice, ChoiceCount, Participant, RankingEntry } from '../types/quiz'

export const CHOICES: Choice[] = ['A', 'B', 'C', 'D']

export const CHOICE_META: Record<
  Choice,
  {
    label: Choice
    bgGradient: string
    border: string
    glow: string
    barColor: string
    badgeBg: string
    textColor: string
  }
> = {
  A: {
    label: 'A',
    bgGradient: 'from-rose-600 via-red-600 to-rose-700',
    border: 'border-rose-400/70',
    glow: 'shadow-[0_0_35px_rgba(244,63,94,0.65)]',
    barColor: 'from-rose-500 to-red-400',
    badgeBg: 'bg-rose-600',
    textColor: 'text-rose-400',
  },
  B: {
    label: 'B',
    bgGradient: 'from-blue-600 via-sky-500 to-indigo-700',
    border: 'border-cyan-400/70',
    glow: 'shadow-[0_0_35px_rgba(0,229,255,0.6)]',
    barColor: 'from-blue-500 to-cyan-400',
    badgeBg: 'bg-blue-600',
    textColor: 'text-cyan-400',
  },
  C: {
    label: 'C',
    bgGradient: 'from-emerald-600 via-green-600 to-teal-700',
    border: 'border-emerald-400/70',
    glow: 'shadow-[0_0_35px_rgba(16,185,129,0.6)]',
    barColor: 'from-emerald-500 to-green-400',
    badgeBg: 'bg-emerald-600',
    textColor: 'text-emerald-400',
  },
  D: {
    label: 'D',
    bgGradient: 'from-amber-500 via-yellow-500 to-orange-600',
    border: 'border-amber-300/80',
    glow: 'shadow-[0_0_35px_rgba(251,191,36,0.65)]',
    barColor: 'from-amber-500 to-yellow-300',
    badgeBg: 'bg-amber-500',
    textColor: 'text-amber-300',
  },
}

export function formatTimeMs(ms: number, decimals: 2 | 3 = 3): string {
  const safeMs = Math.max(0, ms)
  return `${(safeMs / 1000).toFixed(decimals)}秒`
}

export function computeChoiceStats(answers: Answer[]): ChoiceCount[] {
  const total = answers.length
  return CHOICES.map((choice) => {
    const count = answers.filter((a) => a.choice === choice).length
    const percentage = total > 0 ? Math.round((count / total) * 1000) / 10 : 0
    return { choice, count, percentage }
  })
}

export function computeRankings(
  participants: Participant[],
  answers: Answer[],
  period?: number,
): RankingEntry[] {
  const productionAnswers = answers.filter((a) => !a.is_practice)
  const filteredAnswers =
    typeof period === 'number'
      ? productionAnswers.filter((a) => a.period === period)
      : productionAnswers

  const byParticipant = new Map<
    string,
    {
      correctCount: number
      totalCorrectTimeMs: number
      answeredCount: number
      totalAnsweredTimeMs: number
    }
  >()

  for (const p of participants) {
    byParticipant.set(p.id, {
      correctCount: 0,
      totalCorrectTimeMs: 0,
      answeredCount: 0,
      totalAnsweredTimeMs: 0,
    })
  }

  for (const ans of filteredAnswers) {
    const stats = byParticipant.get(ans.participant_id)
    if (!stats) continue
    stats.answeredCount += 1
    stats.totalAnsweredTimeMs += ans.response_time_ms
    if (ans.is_correct === true) {
      stats.correctCount += 1
      stats.totalCorrectTimeMs += ans.response_time_ms
    }
  }

  const rows = participants.map((p) => {
    const stats = byParticipant.get(p.id)!
    return {
      participantId: p.id,
      nickname: p.nickname,
      correctCount: stats.correctCount,
      totalTimeMs: stats.totalCorrectTimeMs,
      answeredCount: stats.answeredCount,
      totalAnsweredTimeMs: stats.totalAnsweredTimeMs,
    }
  })

  rows.sort((a, b) => {
    if (b.correctCount !== a.correctCount) {
      return b.correctCount - a.correctCount
    }
    if (a.correctCount > 0) {
      if (a.totalTimeMs !== b.totalTimeMs) {
        return a.totalTimeMs - b.totalTimeMs
      }
    } else {
      if (b.answeredCount !== a.answeredCount) {
        return b.answeredCount - a.answeredCount
      }
      if (a.totalAnsweredTimeMs !== b.totalAnsweredTimeMs) {
        return a.totalAnsweredTimeMs - b.totalAnsweredTimeMs
      }
    }
    return a.nickname.localeCompare(b.nickname, 'ja')
  })

  let currentRank = 1
  return rows.map((row, idx) => {
    if (idx > 0) {
      const prev = rows[idx - 1]
      const isTied =
        row.correctCount === prev.correctCount &&
        (row.correctCount > 0
          ? row.totalTimeMs === prev.totalTimeMs
          : row.answeredCount === prev.answeredCount &&
            row.totalAnsweredTimeMs === prev.totalAnsweredTimeMs)
      if (!isTied) {
        currentRank = idx + 1
      }
    }

    return {
      rank: currentRank,
      participantId: row.participantId,
      nickname: row.nickname,
      correctCount: row.correctCount,
      totalTimeMs: row.totalTimeMs,
      answeredCount: row.answeredCount,
    }
  })
}
