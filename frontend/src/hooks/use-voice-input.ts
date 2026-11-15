import { useCallback, useEffect, useRef, useState } from "react"

import { fetchVoiceStatus, transcribeAudio } from "@/lib/api"

export type VoiceState = "idle" | "recording" | "transcribing"

// Un oubli de micro ouvert ne doit pas enregistrer indéfiniment.
const MAX_SECONDS = 300
// L'aperçu de ce que Whisper entend, rafraîchi pendant qu'on parle (un modèle plus léger).
const DRAFT_EVERY_MS = 1500
// Au-delà, l'aperçu ne montre que la fin (l'API ne retranscrit que les 30 dernières secondes).
export const DRAFT_WINDOW_S = 30

/** Le format que le navigateur sait enregistrer : Opus en WebM (Chrome, Firefox) ou en Ogg. */
function recordingType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined
  return ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find((type) =>
    MediaRecorder.isTypeSupported(type),
  )
}

/**
 * La dictée : enregistrer au micro, puis faire transcrire par l'API (Whisper, sur la machine).
 * `onText` reçoit le texte transcrit. Le bouton n'apparaît que si l'API sait transcrire et que
 * le navigateur sait enregistrer (page servie en localhost ou en HTTPS).
 */
export function useVoiceInput(onText: (text: string) => void) {
  const [available, setAvailable] = useState(false)
  const [state, setState] = useState<VoiceState>("idle")
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState<string | null>(null)
  // Ce que Whisper a compris jusqu'ici, remplacé par le texte final à l'arrêt.
  const [preview, setPreview] = useState("")
  const recorder = useRef<MediaRecorder | null>(null)
  const chunks = useRef<Blob[]>([])
  const discard = useRef(false)
  // Un démarrage en cours (demande de permission) : un double clic n'ouvre pas deux micros.
  const starting = useRef(false)
  // La page a été quittée : un micro accordé après coup est aussitôt refermé.
  const unmounted = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    const canRecord =
      typeof navigator !== "undefined" &&
      !!navigator.mediaDevices?.getUserMedia &&
      !!recordingType()
    if (!canRecord) return
    fetchVoiceStatus(controller.signal)
      .then((status) => setAvailable(status.available))
      .catch(() => setAvailable(false))
    return () => controller.abort()
  }, [])

  // Le compteur de l'enregistrement, et son arrêt automatique.
  useEffect(() => {
    if (state !== "recording") return
    const timer = setInterval(() => setSeconds((s) => s + 1), 1000)
    const limit = setTimeout(() => recorder.current?.stop(), MAX_SECONDS * 1000)
    // L'aperçu : un seul à la fois, et l'API saute celui qui tomberait pendant un autre.
    const controller = new AbortController()
    let pending = false
    const draft = setInterval(() => {
      const media = recorder.current
      if (pending || !media || chunks.current.length === 0) return
      pending = true
      transcribeAudio(new Blob(chunks.current, { type: media.mimeType }), {
        signal: controller.signal,
        draft: true,
      })
        .then((text) => {
          if (recorder.current === media) setPreview(text.trim())
        })
        // Un aperçu raté ne dit rien : le texte final suit de toute façon.
        .catch(() => {})
        .finally(() => {
          pending = false
        })
    }, DRAFT_EVERY_MS)
    return () => {
      clearInterval(timer)
      clearTimeout(limit)
      clearInterval(draft)
      controller.abort()
    }
  }, [state])

  const start = useCallback(async () => {
    if (starting.current || recorder.current) return
    starting.current = true
    setError(null)
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      setError("Microphone access was refused")
      return
    } finally {
      starting.current = false
    }
    const release = () => stream.getTracks().forEach((track) => track.stop())
    if (unmounted.current) {
      release()
      return
    }
    let media: MediaRecorder
    try {
      media = new MediaRecorder(stream, { mimeType: recordingType() })
    } catch (err) {
      release()
      setError(err instanceof Error ? err.message : String(err))
      return
    }
    chunks.current = []
    media.ondataavailable = (event) => chunks.current.push(event.data)
    media.onstop = async () => {
      // Libère le micro (le voyant du navigateur s'éteint).
      release()
      recorder.current = null
      const recorded = chunks.current
      chunks.current = []
      if (discard.current || unmounted.current || recorded.length === 0) {
        setPreview("")
        setState("idle")
        return
      }
      setState("transcribing")
      try {
        const text = await transcribeAudio(new Blob(recorded, { type: media.mimeType }))
        if (text.trim()) onText(text.trim())
        else setError("Nothing was heard")
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setPreview("")
        setState("idle")
      }
    }
    discard.current = false
    recorder.current = media
    setSeconds(0)
    setPreview("")
    // Un morceau par seconde : l'aperçu a de quoi transcrire sans attendre l'arrêt.
    media.start(1000)
    setState("recording")
  }, [onText])

  /** Arrête et transcrit. */
  const stop = useCallback(() => recorder.current?.stop(), [])

  /** Arrête sans rien transcrire. */
  const cancel = useCallback(() => {
    discard.current = true
    recorder.current?.stop()
  }, [])

  // Quitter la page en pleine dictée coupe le micro, sans rien transcrire.
  useEffect(() => {
    unmounted.current = false
    return () => {
      unmounted.current = true
      discard.current = true
      recorder.current?.stop()
    }
  }, [])

  return { available, state, seconds, error, preview, start, stop, cancel }
}
