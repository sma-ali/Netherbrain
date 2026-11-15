import { useCallback, useEffect, useRef, useState } from "react"

import { fetchVoiceStatus, transcribeAudio } from "@/lib/api"

export type VoiceState = "idle" | "recording" | "transcribing"

// Un oubli de micro ouvert ne doit pas enregistrer indéfiniment.
const MAX_SECONDS = 300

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
  const recorder = useRef<MediaRecorder | null>(null)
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
    return () => {
      clearInterval(timer)
      clearTimeout(limit)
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
    const chunks: Blob[] = []
    media.ondataavailable = (event) => chunks.push(event.data)
    media.onstop = async () => {
      // Libère le micro (le voyant du navigateur s'éteint).
      release()
      recorder.current = null
      if (discard.current || unmounted.current || chunks.length === 0) {
        setState("idle")
        return
      }
      setState("transcribing")
      try {
        const text = await transcribeAudio(new Blob(chunks, { type: media.mimeType }))
        if (text.trim()) onText(text.trim())
        else setError("Nothing was heard")
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setState("idle")
      }
    }
    discard.current = false
    recorder.current = media
    setSeconds(0)
    media.start()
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

  return { available, state, seconds, error, start, stop, cancel }
}
