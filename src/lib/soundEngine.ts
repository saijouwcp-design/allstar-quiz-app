class TVSoundEngine {
  private ctx: AudioContext | null = null
  private muted = false

  private ensureContext(): AudioContext | null {
    if (this.muted) return null
    if (typeof window === 'undefined') return null
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!AudioCtx) return null
      this.ctx = new AudioCtx()
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume()
    }
    return this.ctx
  }

  setMuted(muted: boolean) {
    this.muted = muted
  }

  isMuted(): boolean {
    return this.muted
  }

  unlock() {
    this.ensureContext()
  }

  private playTone(
    freq: number,
    duration: number,
    type: OscillatorType = 'triangle',
    volume = 0.2,
    delay = 0,
  ) {
    const ctx = this.ensureContext()
    if (!ctx) return
    const now = ctx.currentTime + delay
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = type
    osc.frequency.setValueAtTime(freq, now)
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(now)
    osc.stop(now + duration + 0.02)
  }

  /** 出題開始ファンファーレ（レディ・ゴー！） */
  playQuestionStart() {
    this.playTone(523.25, 0.14, 'sawtooth', 0.14, 0)
    this.playTone(659.25, 0.14, 'sawtooth', 0.14, 0.09)
    this.playTone(783.99, 0.16, 'sawtooth', 0.15, 0.18)
    this.playTone(1046.5, 0.45, 'triangle', 0.22, 0.28)
  }

  /** シンキングタイムのチクタク音 */
  playTick(urgent = false) {
    if (urgent) {
      this.playTone(1320, 0.08, 'square', 0.14, 0)
      this.playTone(1760, 0.08, 'triangle', 0.1, 0.05)
    } else {
      this.playTone(880, 0.06, 'sine', 0.1, 0)
    }
  }

  /** タイムアップ / アンサーチェック突入音 */
  playTimeUp() {
    this.playTone(220, 0.55, 'sawtooth', 0.18, 0)
    this.playTone(164.81, 0.65, 'triangle', 0.2, 0.05)
  }

  /** 正解発表ファンファーレ */
  playCorrectReveal() {
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5]
    notes.forEach((n, i) => {
      this.playTone(n, i === notes.length - 1 ? 0.6 : 0.16, 'triangle', 0.2, i * 0.075)
    })
  }

  /** ドラムロール（約0.85秒） */
  playDrumroll(durationSec = 0.85) {
    const ctx = this.ensureContext()
    if (!ctx) return
    const steps = Math.max(8, Math.floor(durationSec * 22))
    for (let i = 0; i < steps; i++) {
      const t = (i / steps) * durationSec
      const freq = 140 + (i % 2) * 35
      this.playTone(freq, 0.04, 'triangle', 0.09 + (i / steps) * 0.06, t)
    }
  }

  /** 順位オープン音 */
  playRankReveal(isChampion = false) {
    if (isChampion) {
      const chord = [523.25, 659.25, 783.99, 1046.5]
      chord.forEach((f) => this.playTone(f, 0.9, 'triangle', 0.15, 0))
      this.playTone(1046.5, 0.25, 'sawtooth', 0.14, 0.15)
      this.playTone(1318.5, 0.25, 'sawtooth', 0.14, 0.3)
      this.playTone(1567.98, 0.9, 'triangle', 0.22, 0.45)
    } else {
      this.playTone(659.25, 0.12, 'triangle', 0.16, 0)
      this.playTone(987.77, 0.28, 'triangle', 0.18, 0.07)
    }
  }
}

export const soundEngine = new TVSoundEngine()
