import { describe, expect, it } from "vitest"

import { dictationParts, insertDictation } from "./dictation"

describe("dictation in the message box", () => {
  it("inserts the dictated text at the cursor", () => {
    expect(insertDictation("", "bonjour", 0)).toEqual({
      value: "bonjour",
      caret: 7,
    })
    expect(insertDictation("Salut", "ça va", 5)).toEqual({
      value: "Salut ça va",
      caret: 11,
    })
    // Au milieu : une espace de chaque côté, le curseur juste après le texte dicté.
    expect(insertDictation("Salut toi", "à", 5)).toEqual({
      value: "Salut à toi",
      caret: 7,
    })
    expect(insertDictation("Salut toi", "ô", 0)).toEqual({
      value: "ô Salut toi",
      caret: 1,
    })
  })

  it("does not double the spaces or break the line", () => {
    expect(insertDictation("Salut ", "ça va", 6).value).toBe("Salut ça va")
    expect(insertDictation("Salut\n", "ça va", 6).value).toBe("Salut\nça va")
    expect(insertDictation("Salut toi", "à", 6).value).toBe("Salut à toi")
  })

  it("puts a cursor outside the text at the end", () => {
    expect(insertDictation("Salut", "ça va", 99).value).toBe("Salut ça va")
    expect(insertDictation("Salut", "ça va", -1).value).toBe("ça va Salut")
  })

  it("leaves the text alone when nothing was heard", () => {
    expect(insertDictation("Salut", "", 5)).toEqual({
      value: "Salut",
      caret: 5,
    })
  })

  it("splits the text around the live preview", () => {
    expect(dictationParts("Salut toi", "à", 5)).toEqual({
      before: "Salut",
      inserted: " à",
      after: " toi",
    })
    expect(dictationParts("Salut", "", 5)).toEqual({
      before: "Salut",
      inserted: "",
      after: "",
    })
  })
})
