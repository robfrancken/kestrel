// Where JSON text first goes wrong. V8's JSON.parse names a position for most errors but not for an unexpected token
// ("Unexpected token '}', ... is not valid JSON"), so this scanner finds it: a strict JSON grammar check that
// returns the offset of the first character it can't accept, or null when the text is valid.

const WS = new Set([' ', '\t', '\n', '\r']);
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
// JSON strings may not hold raw control characters, so the class names them.
// eslint-disable-next-line no-control-regex
const STRING = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;

class Bad extends Error {
  constructor(readonly offset: number) {
    super('bad JSON');
  }
}

export function jsonErrorOffset(text: string): number | null {
  let i = 0;
  const skip = () => {
    while (i < text.length && WS.has(text[i] ?? '')) i++;
  };
  const match = (pattern: RegExp): boolean => {
    pattern.lastIndex = i;
    const found = pattern.exec(text);
    if (found === null) return false;
    i += found[0].length;
    return true;
  };
  const expect = (char: string) => {
    if (text[i] !== char) throw new Bad(i);
    i++;
  };
  const value = (): void => {
    skip();
    const char = text[i];
    if (char === '{') {
      i++;
      skip();
      if (text[i] === '}') return void i++;
      for (;;) {
        skip();
        if (!match(STRING)) throw new Bad(i);
        skip();
        expect(':');
        value();
        skip();
        if (text[i] === '}') return void i++;
        expect(',');
      }
    }
    if (char === '[') {
      i++;
      skip();
      if (text[i] === ']') return void i++;
      for (;;) {
        value();
        skip();
        if (text[i] === ']') return void i++;
        expect(',');
      }
    }
    for (const literal of ['true', 'false', 'null']) {
      if (text.startsWith(literal, i)) return void (i += literal.length);
    }
    if (!match(STRING) && !match(NUMBER)) throw new Bad(i);
  };
  try {
    value();
    skip();
    return i === text.length ? null : i;
  } catch (error) {
    if (error instanceof Bad) return error.offset;
    throw error;
  }
}
