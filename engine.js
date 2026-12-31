//コード長いんでこのコード解析する人は頑張って()
function tokenize(code) {
  const tokens = [];
  let i = 0;
  let line = 1;
  while (i < code.length) {
    const ch = code[i];
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++;
      continue;
    }
    if (ch === '\n') {
      tokens.push({ type: 'NEWLINE', line });
      i++;
      line++;
      continue;
    }
    if (ch === '(' || ch === ')' || ch === ',' || ch === '@') {
      tokens.push({ type: ch, value: ch, line });
      i++;
      continue;
    }
    if (ch === '"') {
      let str = '';
      const startLine = line;
      i++;
      while (i < code.length && code[i] !== '"') {
        if (code[i] === '\n') line++;
        if (code[i] === '\\') {
          i++;
          const esc = code[i];
          if (esc === 'n') str += '\n';
          else if (esc === 't') str += '\t';
          else str += esc ?? '';
        } else {
          str += code[i];
        }
        i++;
      }
      if (i >= code.length) {
        throw new Error(`[Line ${startLine}] 文字列の '"' が閉じられていません`);
      }
      i++;
      tokens.push({ type: 'LITERAL', value: str, line: startLine });
      continue;
    }
    let ident = '';
    while (i < code.length && !/[\s(),@"']/.test(code[i])) {
      ident += code[i++];
    }
    if (ident.length > 0) {
      tokens.push({ type: 'IDENT', value: ident, line });
    } else {
      throw new Error(`[Line ${line}] 不正な文字です: ${ch}`);
    }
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
    skipNewlines();
    const tok = peek();
    if (!tok) throw new Error('予期しないコードの終端です');
    if (tok.type === 'LITERAL') {
      consume();
      return { value: tok.value, line: tok.line };
    }
    if (tok.type !== 'IDENT') {
      throw new Error(`[Line ${tok.line}] 予期しないトークンです: ${tok.value ?? tok.type}`);
    }
    const name = consume().value;
    const line = tok.line;
    if (peek()?.type === '(') {
      consume(); // '('
      const args = [];
      skipNewlines();
      while (peek() && peek().type !== ')') {
        args.push(parseExpr());
        skipNewlines();
        if (peek()?.type === ',') {
          consume();
          skipNewlines();
        } else if (peek()?.type !== ')') {
          throw new Error(`[Line ${peek()?.line ?? line}] 引数の区切り ',' または閉じ括弧 ')' が必要です`);
        }
      }
      if (peek()?.type !== ')') {
        throw new Error(`[Line ${line}] '${name}' の閉じ括弧 ')' がありません`);
      }
      consume();
      return { name, args, line };
    }
    return { name, line };
  }
  const targets = [];
  while (pos < tokens.length) {
    skipNewlines();
    if (pos >= tokens.length) break;

    if (peek().type !== '@') {
      throw new Error(`[Line ${peek().line}] スプライト定義 '@' が必要です`);
    }
    const atTok = consume();
    const nameTok = consume();
    if (!nameTok || nameTok.type !== 'IDENT') {
      throw new Error(`[Line ${atTok.line}] '@' の後にスプライト名が必要です`);
    }
    const name = nameTok.value;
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
function encodeSignedLEB128(value) {
  const res = [];
  let more = true;
  while (more) {
    let byte = value & 0x7f;
    value >>= 7;
    if ((value === 0 && (byte & 0x40) === 0) || (value === -1 && (byte & 0x40) !== 0)) {
      more = false;
    } else {
      byte |= 0x80;
    }
    res.push(byte);
  }
  return res;
}
function encodeUnsignedLEB128(value) {
  const res = [];
  do {
    let byte = value & 0x7f;
    value >>>= 7;
    if (value !== 0) byte |= 0x80;
    res.push(byte);
  } while (value !== 0);
  return res;
}
function encodeString(str) {
  const encoder = new TextEncoder();
  const bytes = Array.from(encoder.encode(str));
  return [...encodeUnsignedLEB128(bytes.length), ...bytes];
}
function createSection(sectionId, payload) {
  return [sectionId, ...encodeUnsignedLEB128(payload.length), ...payload];
}
let wasm = null;
function compileNode(node, block_data, runnerCache = new Map()) {
  const bytes = [];
  const emit = (...b) => bytes.push(...b);
  if ('args' in node) {
    const compiledArgs = node.args.map(arg => compileNode(arg, block_data, runnerCache));
    const def = block_data[node.name];
    if (!def || typeof def.code !== 'string') {
      throw new Error(`[Line ${node.line}] 未定義のブロック、またはcodeがありません: ${node.name}`);
    }
    let runner = runnerCache.get(node.name);
    if (!runner) {
      runner = new Function('emit', 'args', 'node', 'encodeSignedLEB128', 'encodeUnsignedLEB128', def.code);
      runnerCache.set(node.name, runner);
    }
    runner(emit, compiledArgs, node, encodeSignedLEB128, encodeUnsignedLEB128);
    return bytes;
  }
  if ('name' in node && node.name !== '' && !isNaN(Number(node.name))) {
    const num = parseInt(node.name, 10);
    emit(0x41, ...encodeSignedLEB128(num));
    return bytes;
  }
  if ('value' in node) {
    return bytes;
  }
  return bytes;
}
function create_wasm(data, block_data) {
  const header = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  const typeSection = createSection(1, [
    0x01,
    0x60, 0x00, 0x00 
  ]);
  const funcSection = createSection(3, [
    0x01,
    0x00
  ]);
  const memorySection = createSection(5, [
    0x01,
    0x00, 0x01 
  ]);
  const exportSection = createSection(7, [
    0x02,
    ...encodeString('mem'), 0x02, 0x00,
    ...encodeString('main'), 0x00, 0x00
  ]);
  const runnerCache = new Map();
  const codeBytes = [];
  for (let i = 0; i < data.length; i++) {
    for (let j = 0; j < data[i].body.length; j++) {
      codeBytes.push(...compileNode(data[i].body[j], block_data, runnerCache));
    }
  }
  const funcBody = [
    0x00,
    ...codeBytes,
    0x0b
  ];

  const codeSection = createSection(10, [
    0x01,
    ...encodeUnsignedLEB128(funcBody.length),
    ...funcBody
  ]);

  return new Uint8Array([
    ...header,
    ...typeSection,
    ...funcSection,
    ...memorySection,
    ...exportSection,
    ...codeSection
  ]);
}
async function updateWasm(newBytes) {
  wasm = null;
  const bytes = newBytes instanceof Uint8Array ? newBytes : new Uint8Array(newBytes);
  const { instance } = await WebAssembly.instantiate(bytes);
  wasm = instance;
  return instance;
}
function demo_block_data() {
  return {
    "plus": {
      "input": [
        ["number", "number"],
        ["value", "value"],
      ],
      "look": {
        "color": "#59C059",
        "type": "Operators",
        "shape": ["return", "input", "+", "input"]
      },
      "code": `
      `
    },
    "forever": {
    },
  };
}
