import { describe, expect, it } from "vitest"
import { normalizeSearchText, searchOptions } from "./search-text"

describe("Arabic-aware option search", () => {
  it("normalizes marks, tatweel and common Arabic letter variants for matching", () => {
    expect(normalizeSearchText("إِبْرَاهِيمـى")).toBe("ابراهيمي")
  })

  it("ranks exact and prefix matches ahead of typo-tolerant matches", () => {
    const options = ["المورد إبراهيم", "إبراهيم", "إبراهم"]
    const results = searchOptions(options, "ابراهيم", value => value)
    expect(results[0]).toBe("إبراهيم")
    expect(results).toContain("إبراهم")
    expect(results).toContain("المورد إبراهيم")
  })
})
