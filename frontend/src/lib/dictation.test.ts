import { describe, expect, it } from "vitest"

import { dictationView, joinDictation } from "./dictation"

describe("dictation in the message box", () => {
  it("adds the dictated text after what was typed", () => {
    expect(joinDictation("", "bonjour")).toBe("bonjour")
    expect(joinDictation("Salut  ", "ça va")).toBe("Salut ça va")
    expect(joinDictation("   ", "ça va")).toBe("ça va")
    expect(joinDictation("Salut", "")).toBe("Salut")
  })

  it("shows the live preview where the text will go", () => {
    expect(dictationView("Salut", "", false)).toBe("Salut")
    expect(dictationView("Salut", "ça va", false)).toBe("Salut ça va")
    // Au-delà de la fenêtre de l'aperçu, seule la fin est montrée.
    expect(dictationView("", "la fin", true)).toBe("… la fin")
  })
})
