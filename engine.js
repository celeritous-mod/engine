function tokenize(code) {
  const tokens = [];
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '\r') {
      i++;
      continue;
    }
    if (ch === '\n') {
      tokens.push({ type: 'NEWLINE' });
      i++;
      continue;
    }
    if (ch === '(' || ch === ')' || ch === ',' || ch === '@') {
      tokens.push({ type: ch, value: ch });
      i++;
      continue;
    }
    if (ch === '"') {
      let str = '';
      i++;
      while (code[i] !== '"') {
        if (code[i] === '\\') {
          i++;
          str += code[i];
        } else {
          str += code[i];
        }
        i++;
      }
      i++;
      tokens.push({ type: 'LITERAL', value: str });
      continue;
    }
    let ident = '';
    while (i < code.length && /[a-zA-Z0-9]/.test(code[i])) {
      ident += code[i++];
    }
    tokens.push({ type: 'IDENT', value: ident });
  }
  return tokens;
}
function parse(tokens) {
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];
  const skipNewlines = () => {
    while (peek()?.type === 'NEWLINE') consume();
  };
  function parseExpr() {
    const tok = peek();
    if (tok.type === 'LITERAL') {
      consume();
      return { value: tok.value };
    }
    const name = consume().value;
    if (peek()?.type === '(') {
      consume();
      const args = [];
      while (peek()?.type !== ')') {
        args.push(parseExpr());
        if (peek()?.type === ',') consume();
      }
      consume();
      return { name, args };
    }
    return { name };
  }
  const targets = [];
  while (pos < tokens.length) {
    skipNewlines();
    if (pos >= tokens.length) break;
    consume();
    const name = consume().value;
    skipNewlines();
    const body = [];
    while (pos < tokens.length && peek().type !== '@') {
      body.push(parseExpr());
      skipNewlines();
    }
    targets.push({ name, body });
  }
  return targets;
}
