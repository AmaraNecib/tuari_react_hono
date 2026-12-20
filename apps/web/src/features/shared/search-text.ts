import Fuse from "fuse.js"

/** Normalize Arabic text for search matching only; display and stored values stay untouched. */
export function normalizeSearchText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/[ىی]/g, "ي")
    .replace(/ک/g, "ك")
    .replace(/ة/g, "ه")
    .toLocaleLowerCase()
}

export function searchOptions<T>(options: T[], query: string, getSearchText: (option: T) => string): T[] {
  const needle = normalizeSearchText(query.trim())
  if (!needle) return options
  const indexed = options.map((option, index) => ({ option, index, text: normalizeSearchText(getSearchText(option)) }))
  const fuse = new Fuse(indexed, { keys: ["text"], threshold: 0.38, ignoreLocation: true, minMatchCharLength: 1, includeScore: true })
  return fuse.search(needle).sort((a, b) => {
    const aExact = a.item.text === needle ? 0 : a.item.text.startsWith(needle) ? 1 : 2
    const bExact = b.item.text === needle ? 0 : b.item.text.startsWith(needle) ? 1 : 2
    return aExact - bExact || (a.score ?? 1) - (b.score ?? 1) || a.item.index - b.item.index
  }).map(result => result.item.option)
}
