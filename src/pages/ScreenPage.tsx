import { useCallback, useState } from 'react'
import { Volume2, VolumeX } from 'lucide-react'
import { ConnectionFallback } from '../components/ConnectionFallback'
import { ProjectionStage } from '../components/ProjectionStage'
import { useQuizRoom } from '../hooks/useQuizRoom'
import { soundEngine } from '../lib/soundEngine'
import type { VideoAction } from '../types/quiz'

export function ScreenPage() {
  const [videoSignal, setVideoSignal] = useState<{ action: VideoAction; seq: number } | null>(
    null,
  )

  const handleVideoAction = useCallback((action: VideoAction) => {
    setVideoSignal((prev) => ({ action, seq: (prev?.seq ?? 0) + 1 }))
  }, [])

  const {
    gameState,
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
  const [muted, setMuted] = useState(false)
  const [audioUnlocked, setAudioUnlocked] = useState(false)

  const handleAudioButton = () => {
    if (!audioUnlocked) {
      soundEngine.unlock()
      setAudioUnlocked(true)
      setMuted(false)
      soundEngine.setMuted(false)
      return
    }
    const next = !muted
    setMuted(next)
    soundEngine.setMuted(next)
  }

  if (loading || !gameState) {
    return (
      <ConnectionFallback
        error={error}
        loadingLabel="投影スクリーンに接続中..."
        onRetry={() => void reload()}
      />
    )
  }

  return (
    <div className="relative min-h-screen bg-[#05070d]">
      <ProjectionStage
        gameState={gameState}
        participants={participants}
        answers={answers}
        showQrOnWaiting
        enableAudio={!muted}
        clockOffsetMs={clockOffsetMs}
        videoSignal={videoSignal}
      />

      <button
        type="button"
        onClick={handleAudioButton}
        className="fixed right-4 bottom-4 z-30 flex cursor-pointer items-center gap-1.5 rounded-full border border-slate-700/80 bg-slate-950/75 px-3 py-1.5 text-xs font-bold text-slate-300 opacity-75 backdrop-blur transition hover:border-cyan-400/60 hover:opacity-100"
      >
        {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5 text-cyan-300" />}
        {!audioUnlocked ? '音声を有効化' : muted ? '消音中' : '音声ON'}
      </button>
    </div>
  )
}
