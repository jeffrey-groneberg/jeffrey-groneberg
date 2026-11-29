// GRIMBYTE's answer to "What are his highlights?" may go on screen only if every clause restates one of the résumé's
// highlights (facts.html's <ul class="highlights">) in that highlight's own words and order. A clause may stop early
// where a phrase of the highlight ends (before a comma, its years in brackets, or a word such as at, for, in or within)
// and may still close with the highlight's years. It may say his for my and he for I, use other word endings, and add
// or drop a, an, the and have. No word may be moved, swapped or added, so "2,500+ participants a year in his workshops"
// passes and "2,500+ workshops a year" fails.

const SAME = { his: "my", he: "i", him: "me" };
const SKIP = new Set(["a", "an", "the", "have", "has", "had"]);
const PHRASE = new Set(["at", "for", "in", "within", "since", "from", "to", "as", "and", "i"]);

// lower-case words without their endings, each marked if a phrase of the text starts there
function words(s) {
  const out = [];
  let phrase = false;
  const raw = s
    .toLowerCase()
    .replace(/\[\d+\]/g, " ")
    .replace(/[–—]/g, "-")
    .replace(/(\d),(\d)/g, "$1$2")
    .replace(/[(),;:]/g, " , ")
    .split(/\s+/);
  for (const r of raw) {
    const w = r.replace(/^["“”'‘’]+|[.!?"“”'‘’]+$/g, "");
    if (!w) continue;
    if (w === ",") {
      phrase = true;
      continue;
    }
    const word = SAME[w] || (w.length > 3 ? w.replace(/(ing|ed|es|s)$/, "") : w);
    if (SKIP.has(word)) continue;
    out.push({ word, phrase: phrase || PHRASE.has(word) });
    phrase = false;
  }
  return out;
}

function highlightsOf(factsHtml) {
  const list = factsHtml.match(/<ul class="highlights">([\s\S]*?)<\/ul>/)?.[1] || "";
  const plain = (s) => s.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
  return [...list.matchAll(/<li>([\s\S]*?)<\/li>/g)]
    .map((m) => {
      const text = plain(m[1]);
      return {
        words: words(text),
        // where its closing years in brackets start
        years: words(text.replace(/\s*\([^()]*\)$/, "")).length,
        value: words(plain(m[1].match(/<b>([\s\S]*?)<\/b>/)?.[1] || "")).length,
      };
    })
    .filter((h) => h.value);
}

function restates(clause, h) {
  const c = words(clause).map((x) => x.word);
  const s = h.words;
  const same = (from, to, at) => s.slice(from, to).every((x, i) => x.word === c[at + i]);
  for (let n = h.value + 1; n <= h.years; n++) {
    if (n < s.length && !s[n].phrase) continue;
    if (!same(0, n, 0)) continue;
    if (c.length === n) return true;
    if (c.length === n + s.length - h.years && same(h.years, s.length, n)) return true;
  }
  return false;
}

// why the answer can't go on screen; none if it can
export function answerProblems(a, factsHtml, question) {
  const highlights = highlightsOf(factsHtml);
  const why = [];
  if (a.q !== question) why.push(`it answers "${a.q}"`);
  if (a.refused) why.push("it refused");
  if (!highlights.length) why.push("the résumé's highlights were not found");
  const body = a.text.replace(/^\s*(?:his|jeffrey(?: groneberg)?'s) highlights (?:include|are)\s*:?\s*/i, "");
  if (body === a.text) why.push("it doesn't open by naming his highlights");
  const clauses = body
    .split(/,\s+(?:and\s+)?(?=\d)|\s+and\s+(?=\d)/)
    .map((c) => c.trim())
    .filter(Boolean);
  if (!clauses.length) why.push("it names no highlight");
  for (const c of clauses) {
    if (!highlights.some((h) => restates(c, h))) why.push(`"${c}" isn't one of the highlights in its own words and order`);
  }
  return why;
}
