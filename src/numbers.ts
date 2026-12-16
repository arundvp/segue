const CARDINALS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
};

const TENS: Array<[string, number]> = [
  ['twenty', 20], ['thirty', 30], ['forty', 40], ['fifty', 50],
  ['sixty', 60], ['seventy', 70], ['eighty', 80], ['ninety', 90],
];

const ORDINALS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7,
  eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13,
  fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18,
  nineteenth: 19, twentieth: 20, thirtieth: 30, fortieth: 40, fiftieth: 50,
  sixtieth: 60, seventieth: 70, eightieth: 80, ninetieth: 90, hundredth: 100,
};

const ORDINAL_UNITS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7,
  eighth: 8, ninth: 9,
};

const DECADES: Record<string, number> = {
  twenties: 20, thirties: 30, forties: 40, fifties: 50,
  sixties: 60, seventies: 70, eighties: 80, nineties: 90,
};

function parseCardinalWord(token: string): number | null {
  if (token in CARDINALS) return CARDINALS[token];
  if (token === 'onehundred' || token === 'ahundred') return 100;
  for (const [tens, value] of TENS) {
    if (!token.startsWith(tens)) continue;
    const rest = token.slice(tens.length);
    if (rest in CARDINALS) {
      const unit = CARDINALS[rest];
      if (unit >= 1 && unit <= 9) return value + unit;
    }
  }
  return null;
}

function parseOrdinalWord(token: string): number | null {
  if (token in ORDINALS) return ORDINALS[token];
  if (token === 'onehundredth') return 100;
  for (const [tens, value] of TENS) {
    if (!token.startsWith(tens)) continue;
    const rest = token.slice(tens.length);
    if (rest in ORDINAL_UNITS) return value + ORDINAL_UNITS[rest];
  }
  return null;
}

function parseNumberPhrase(parts: string[]): string | null {
  if (parts.length === 0) return null;
  if (parts.length === 2 && /^\d+$/.test(parts[0]) && parts[1] === 's') {
    return 'd' + Number(parts[0]);
  }
  if (parts.length === 1) {
    const token = parts[0];
    if (/^[nodp]\d+$/.test(token)) return token;
    if (/^\d+$/.test(token)) return 'n' + Number(token);
    let match = /^(\d+)(st|nd|rd|th)$/.exec(token);
    if (match) return 'o' + Number(match[1]);
    match = /^(\d+)s$/.exec(token);
    if (match) return 'd' + Number(match[1]);
    const ordinal = parseOrdinalWord(token);
    if (ordinal !== null) return 'o' + ordinal;
    const decade = DECADES[token];
    if (decade !== undefined) return 'd' + decade;
    const cardinal = parseCardinalWord(token);
    if (cardinal !== null) return 'n' + cardinal;
    return null;
  }
  const joined = parts.join('');
  const ordinal = parseOrdinalWord(joined);
  if (ordinal !== null) return 'o' + ordinal;
  const cardinal = parseCardinalWord(joined);
  if (cardinal !== null) return 'n' + cardinal;
  return null;
}

export function numberKey(raw: string): string | null {
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  const spaced = lower.replace(/%/g, ' percent ').replace(/[^a-z0-9]+/g, ' ').trim();
  const parts = spaced.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.includes('percent') || parts.includes('pct')) {
    const rest = parts.filter((part) => part !== 'percent' && part !== 'pct');
    const parsed = parseNumberPhrase(rest);
    if (parsed === null || !parsed.startsWith('n')) return null;
    return 'p' + parsed.slice(1);
  }
  return parseNumberPhrase(parts);
}

export function numberValue(normalized: string): number | null {
  const key = numberKey(normalized);
  if (key === null) return null;
  const value = Number(key.slice(1));
  return Number.isFinite(value) ? value : null;
}

export function canonicalizeWords(words: string[]): string[] {
  const out: string[] = [];
  let index = 0;
  while (index < words.length) {
    const token = words[index];
    if (/%/.test(token)) {
      const key = numberKey(token);
      if (key !== null && key.startsWith('p')) {
        out.push(key.slice(1), 'percent');
        index += 1;
        continue;
      }
    }
    let consumed = 0;
    for (let count = Math.min(3, words.length - index); count >= 2; count -= 1) {
      const key = numberKey(words.slice(index, index + count).join(' '));
      if (key !== null && !key.startsWith('p')) {
        out.push(key);
        consumed = count;
        break;
      }
    }
    if (consumed > 0) {
      index += consumed;
      continue;
    }
    out.push(token);
    index += 1;
  }
  return out;
}
