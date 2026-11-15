// What a person wrote, as record_decision checks it (security audit C2,
// 2026-11-13). A decision reaches every chat as what a person said, so it is
// recorded only in their own words: every figure and every word that carries
// meaning in what's recorded must be in the message they typed. Grammar words
// don't count, plurals and tenses fold, and "two" is 2.

const NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  hundred: 100,
};

/** Words that carry no meaning of their own. "All", "any", "no", "not", "only" and "without" do, so they aren't here. */
const GRAMMAR = new Set(
  (
    "a an the to of for in on at by and or nor with from as is are was were be been being it its this that these those there here " +
    "we our ours us you your yours they them their i me my mine he him his she her will would shall should can could may might must " +
    "do does did so if then than who whom whose what which when where how why up into onto about per each also just very really please now"
  ).split(" "),
);

const TOKEN = /\d[\d,]*(?:\.\d+)?|[a-z]+/g;

/** Plurals and tenses folded: "campaigns" and "campaign", "paused" and "pause", "running" and "run". */
function stem(word: string): string {
  let w = word;
  if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  if (/([b-df-hj-np-tv-z])\1$/.test(w) && !/(ll|ss|zz)$/.test(w)) w = w.slice(0, -1);
  if (w.length > 3 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

interface Read {
  /** Meaningful words, as written (lowercase), with their stems. */
  words: Array<{ word: string; stem: string }>;
  numbers: number[];
}

function read(text: string): Read {
  const out: Read = { words: [], numbers: [] };
  const plain = text.toLowerCase().replace(/[’']s\b/g, "").replace(/[’']/g, "");
  for (const token of plain.match(TOKEN) ?? []) {
    if (/^\d/.test(token)) {
      const n = Number(token.replace(/,/g, ""));
      if (Number.isFinite(n)) out.numbers.push(n);
      continue;
    }
    if (token in NUMBER_WORDS) {
      out.numbers.push(NUMBER_WORDS[token]!);
      continue;
    }
    if (GRAMMAR.has(token)) continue;
    out.words.push({ word: token, stem: stem(token) });
  }
  return out;
}

/**
 * The words and figures of `recorded` that aren't in `said`, in order and once
 * each (figures as plain numbers). Empty when everything recorded is the person's.
 */
export function notSaid(said: string, recorded: string): string[] {
  const theirs = read(said);
  const stems = new Set(theirs.words.map((w) => w.stem));
  const numbers = new Set(theirs.numbers);
  const mine = read(recorded);
  const missing = [...mine.numbers.filter((n) => !numbers.has(n)).map(String), ...mine.words.filter((w) => !stems.has(w.stem)).map((w) => w.word)];
  return [...new Set(missing)];
}
