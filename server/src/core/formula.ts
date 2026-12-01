/**
 * Sentetik parite formülleri için güvenli ifade ayrıştırıcı (eval kullanılmaz).
 * Desteklenenler: + - * / ^, parantez, tekli eksi, sayılar, sembol referansları ve fonksiyonlar.
 * Sembol referansı: {USDTRY} veya doğrudan USDTRY. Örnek gram altın: XAUUSD * USDTRY / 31.1034768
 */
type Node =
  | { k: 'num'; v: number }
  | { k: 'ref'; code: string }
  | { k: 'neg'; a: Node }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'fn'; name: string; args: Node[] };

const FUNCS: Record<string, (...a: number[]) => number> = {
  min: Math.min,
  max: Math.max,
  abs: Math.abs,
  sqrt: Math.sqrt,
  pow: Math.pow,
  avg: (...a) => a.reduce((x, y) => x + y, 0) / (a.length || 1),
  round: (x, n = 0) => { const f = 10 ** n; return Math.round(x * f) / f; },
};

interface Token { t: 'num' | 'id' | 'ref' | 'op' | 'lp' | 'rp' | 'comma'; v: string; pos: number }

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9.eE]/.test(src[j])) {
        if ((src[j] === 'e' || src[j] === 'E') && /[+-]/.test(src[j + 1] ?? '')) j++;
        j++;
      }
      out.push({ t: 'num', v: src.slice(i, j), pos: i }); i = j; continue;
    }
    if (c === '{') {
      const j = src.indexOf('}', i);
      if (j < 0) throw new Error(`Kapanmayan süslü parantez (konum ${i + 1})`);
      out.push({ t: 'ref', v: src.slice(i + 1, j).trim(), pos: i }); i = j + 1; continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_.]/.test(src[j])) j++;
      out.push({ t: 'id', v: src.slice(i, j), pos: i }); i = j; continue;
    }
    if ('+-*/^'.includes(c)) { out.push({ t: 'op', v: c, pos: i }); i++; continue; }
    if (c === '(') { out.push({ t: 'lp', v: c, pos: i }); i++; continue; }
    if (c === ')') { out.push({ t: 'rp', v: c, pos: i }); i++; continue; }
    if (c === ',') { out.push({ t: 'comma', v: c, pos: i }); i++; continue; }
    throw new Error(`Beklenmeyen karakter "${c}" (konum ${i + 1})`);
  }
  return out;
}

function parse(tokens: Token[]): Node {
  let p = 0;
  const peek = () => tokens[p];
  const next = () => tokens[p++];
  const prec: Record<string, number> = { '+': 1, '-': 1, '*': 2, '/': 2, '^': 3 };

  function primary(): Node {
    const t = next();
    if (!t) throw new Error('İfade beklenmedik şekilde bitti');
    if (t.t === 'num') {
      const v = Number(t.v);
      if (!Number.isFinite(v)) throw new Error(`Geçersiz sayı: ${t.v}`);
      return { k: 'num', v };
    }
    if (t.t === 'ref') return { k: 'ref', code: t.v.toUpperCase() };
    if (t.t === 'id') {
      if (peek()?.t === 'lp' && FUNCS[t.v.toLowerCase()]) {
        next();
        const args: Node[] = [];
        if (peek()?.t !== 'rp') {
          for (;;) {
            args.push(expr(0));
            if (peek()?.t === 'comma') { next(); continue; }
            break;
          }
        }
        if (next()?.t !== 'rp') throw new Error('Fonksiyon parantezi kapanmadı');
        return { k: 'fn', name: t.v.toLowerCase(), args };
      }
      return { k: 'ref', code: t.v.toUpperCase() };
    }
    if (t.t === 'op' && t.v === '-') return { k: 'neg', a: expr(3) };
    if (t.t === 'op' && t.v === '+') return expr(3);
    if (t.t === 'lp') {
      const n = expr(0);
      if (next()?.t !== 'rp') throw new Error('Parantez kapanmadı');
      return n;
    }
    throw new Error(`Beklenmeyen ifade "${t.v}" (konum ${t.pos + 1})`);
  }

  function expr(minPrec: number): Node {
    let left = primary();
    for (;;) {
      const t = peek();
      if (!t || t.t !== 'op') break;
      const pr = prec[t.v];
      if (pr < minPrec) break;
      next();
      const right = expr(t.v === '^' ? pr : pr + 1);
      left = { k: 'bin', op: t.v, a: left, b: right };
    }
    return left;
  }

  const n = expr(0);
  if (p < tokens.length) throw new Error(`Fazladan ifade: "${tokens[p].v}" (konum ${tokens[p].pos + 1})`);
  return n;
}

function collect(n: Node, out: Set<string>) {
  if (n.k === 'ref') out.add(n.code);
  else if (n.k === 'neg') collect(n.a, out);
  else if (n.k === 'bin') { collect(n.a, out); collect(n.b, out); }
  else if (n.k === 'fn') n.args.forEach((a) => collect(a, out));
}

function evaluate(n: Node, vals: Record<string, number>): number {
  switch (n.k) {
    case 'num': return n.v;
    case 'ref': {
      const v = vals[n.code];
      if (v == null || !Number.isFinite(v)) return NaN;
      return v;
    }
    case 'neg': return -evaluate(n.a, vals);
    case 'fn': return FUNCS[n.name](...n.args.map((a) => evaluate(a, vals)));
    case 'bin': {
      const a = evaluate(n.a, vals);
      const b = evaluate(n.b, vals);
      switch (n.op) {
        case '+': return a + b;
        case '-': return a - b;
        case '*': return a * b;
        case '/': return b === 0 ? NaN : a / b;
        case '^': return a ** b;
      }
    }
  }
  return NaN;
}

export interface CompiledFormula {
  source: string;
  deps: string[];
  evaluate(values: Record<string, number>): number;
}

export function compileFormula(source: string): CompiledFormula {
  if (!source || source.length > 500) throw new Error('Formül boş veya çok uzun');
  const tree = parse(tokenize(source));
  const deps = new Set<string>();
  collect(tree, deps);
  if (!deps.size) throw new Error('Formül en az bir sembol içermeli');
  return { source, deps: [...deps], evaluate: (v) => evaluate(tree, v) };
}
