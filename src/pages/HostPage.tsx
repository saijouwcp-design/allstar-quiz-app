import { useCallback, useState } from 'react'
import { PanelRightClose, PanelRightOpen } from 'lucide-react'
import { ConnectionFallback } from '../components/ConnectionFallback'
import { HostControlPanel } from '../components/HostControlPanel'
import { ProjectionStage } from '../components/ProjectionStage'
import { useQuizRoom } from '../hooks/useQuizRoom'
import { closeThinkingToClosed, revealCorrectChoice } from '../lib/quizService'
import { soundEngine } from '../lib/soundEngine'
import type { Choice, VideoAction } from '../types/quiz'

export function HostPage() {
  const [videoSignal, setVideoSignal] = useState<{ action: VideoAction; seq: number } | null>(
    null,
  )

  const handleVideoAction = useCallback((action: VideoAction) => {
    setVideoSignal((prev) => ({ action, seq: (prev?.seq ?? 0) + 1 }))
  }, [])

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
    onVideoControl: handleVideoAction,
  })
  const [panelOpen, setPanelOpen] = useState(true)
  const [showQrOnWaiting, setShowQrOnWaiting] = useState(true)
  const [muted, setMuted] = useState(false)
  const [autoCloseOnZero, setAutoCloseOnZero] = useState(true)
  const [drumrollingRank, setDrumrollingRank] = useState<number | null>(null)

  const handleToggleMuted = () => {
    const next = !muted
    setMuted(next)
    soundEngine.setMuted(next)
    if (!next) {
      soundEngine.unlock()
    }
  }

  const handleAutoCloseThinking = useCallback(() => {
    void closeThinkingToClosed()
  }, [])

  const handleSelectCorrectOnStage = useCallback(
    (choice: Choice) => {
      if (
        !gameState ||
        (gameState.status !== 'answercheck' && gameState.status !== 'answer_check')
      ) {
        return
      }
      soundEngine.unlock()
      void revealCorrectChoice(gameState.question_id, choice)
    },
    [gameState],
  )

  if (loading || !gameState) {
    return (
      <ConnectionFallback
        error={error}
        loadingLabel="スタジオ画面を準備中..."
        onRetry={() => void reload()}
      />
    )
  }

  return (
    <div className="relative flex min-h-screen bg-[#05070d]">
      {/* スクリーン投影エリア */}
      <div className="relative min-w-0 flex-1">
        <ProjectionStage
          gameState={gameState}
          participants={participants}
          answers={answers}
          showQrOnWaiting={showQrOnWaiting}
          drumrollingRank={drumrollingRank}
          autoCloseOnZero={autoCloseOnZero}
          onAutoCloseThinking={handleAutoCloseThinking}
          onSelectCorrectChoice={handleSelectCorrectOnStage}
          enableAudio={!muted}
          clockOffsetMs={clockOffsetMs}
          videoSignal={videoSignal}
        />

        <button
          type="button"
          onClick={() => setPanelOpen((v) => !v)}
          className="fixed right-4 bottom-4 z-40 flex cursor-pointer items-center gap-2 rounded-full border border-amber-400/50 bg-slate-950/90 px-4 py-2 text-xs font-black text-amber-300 shadow-[0_0_25px_rgba(0,0,0,0.8)] backdrop-blur transition hover:border-amber-300"
        >
          {panelOpen ? (
            <>
              <PanelRightClose className="h-4 w-4" />
              操作パネルを隠す
            </>
          ) : (
            <>
              <PanelRightOpen className="h-4 w-4" />
              運営パネルを開く
            </>
          )}
        </button>
      </div>

      {/* 画面端コントロールパネル */}
      {panelOpen && (
        <aside className="z-30 h-screen w-92 shrink-0 overflow-y-auto border-l border-amber-400/30 bg-slate-950/95 p-4 pb-20 shadow-2xl">
          {error && (
            <div className="mb-3 rounded-xl border border-rose-500/60 bg-rose-950/70 p-2.5 text-[11px] font-bold text-rose-200">
              同期警告: {error}
            </div>
          )}
          <div className="mb-3 flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900/90 px-3 py-2">
            <span className="text-xs font-bold text-slate-300">
              0秒で自動締切
            </span>
            <button
              type="button"
              onClick={() => setAutoCloseOnZero((v) => !v)}
              className={`cursor-pointer rounded-full px-3 py-0.5 text-[11px] font-black transition ${
                autoCloseOnZero
                  ? 'bg-cyan-500 text-slate-950'
                  : 'bg-slate-700 text-slate-300'
              }`}
            >
              {autoCloseOnZero ? 'ON' : 'OFF'}
            </button>
          </div>

          <HostControlPanel
            gameState={gameState}
            questions={questions}
            participants={participants}
            answers={answers}
            showQrOnWaiting={showQrOnWaiting}
            onToggleQrOnWaiting={() => setShowQrOnWaiting((v) => !v)}
            muted={muted}
            onToggleMuted={handleToggleMuted}
            onDrumrollingRankChange={setDrumrollingRank}
            onLocalVideoControl={handleVideoAction}
            onQuestionsChanged={() => void reload()}
            onResetCompleted={() => void reload()}
            compact
          />
        </aside>
      )}
    </div>
  )
}
