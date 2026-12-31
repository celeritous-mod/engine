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

    const name = consume().value;
    const line = tok.line;

    if (peek()?.type === '(') {
      consume();
      const args = [];
      skipNewlines();
      while (peek() && peek().type !== ')') {
        args.push(parseExpr());
        skipNewlines();
        if (peek()?.type === ',') {
          consume();
          skipNewlines();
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
    consume();
    const nameTok = consume();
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
let wasm_b = []
function create_wasm(data,block_data) {
  wasm_b = [0x00,0x61,0x73,0x6d,0x01,0x00,0x00,0x00];
  memory_set = [0x05, 0x03, 0x01, 0x00, 0x01];
  export_set = [0x07,0x01,0x03,0x6d,0x65,0x6d,0x02,0x00];
  for (let i = 0;i < data.length;i++){
    
  }
  wasm_b = [...wasm_b,...memory_set,0x07,...export_set]
  return wasm_b
}
function demo_block_data() {
  return {
    "plus":{
      "input":[
        ["number","number"],
        ["value","value"],
      ],
      "look":{
        "color":"#59C059",
        "type":"Operators",
        "shape":["return","input","+","input"]
      },
      "code":`
      
      `
    },
    "forever":{
      
    },
  }
}
let wasm = null;
async function updateWasm(newBytes) {
  wasm = null;
  const bytes = Array.isArray(newBytes) ? new Uint8Array(newBytes) : newBytes;
  const { instance } = await WebAssembly.instantiate(bytes);
  wasm = instance;
}
