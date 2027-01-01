//トークナイザーー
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
      consume();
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
//ヘルパー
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
function encodeF64(value) {
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setFloat64(0, value, true);
  return Array.from(new Uint8Array(buf));
}
function createSection(sectionId, payload) {
  return [sectionId, ...encodeUnsignedLEB128(payload.length), ...payload];
}
//本体
let wasm = null;
let wasmWorker = null;
let wasmWorkerUrl = null;
let sharedMemory = null;
let controlBuffer = null;
const SHARED_MEM_INITIAL_PAGES = 1;
const SHARED_MEM_MAX_PAGES = 16;
//必要性不明だが一応
function createWorkerScript() {
  return `
    let instance = null;
    let ctrl = null;

    const STOP_ERROR = new Error('WASM_STOPPED');

    self.onmessage = async (e) => {
      const { type, bytes, memory, control } = e.data;

      if (type === 'init') {
        try {
          ctrl = new Int32Array(control);
          const importObject = {
            env: {
              mem: memory,
              // ms ミリ秒待機する（i32 / 無限ループ対応・停止割り込み対応）
              wait: (ms) => {
                if (Atomics.load(ctrl, 0) !== 0) {
                  throw STOP_ERROR;
                }
                const waitMs = Math.max(0, ms | 0);
                if (waitMs > 0) {
                  Atomics.wait(ctrl, 0, 0, waitMs);
                }
                if (Atomics.load(ctrl, 0) !== 0) {
                  throw STOP_ERROR;
                }
              },
              // sec 秒待機する（f64 / Scratch互換「◯秒待つ」用）
              wait_sec: (sec) => {
                if (Atomics.load(ctrl, 0) !== 0) {
                  throw STOP_ERROR;
                }
                const waitMs = Math.max(0, Math.round(sec * 1000));
                if (waitMs > 0) {
                  Atomics.wait(ctrl, 0, 0, waitMs);
                }
                if (Atomics.load(ctrl, 0) !== 0) {
                  throw STOP_ERROR;
                }
              }
            }
          };
          const result = await WebAssembly.instantiate(bytes, importObject);
          instance = result.instance;
          self.postMessage({ type: 'ready' });
        } catch (err) {
          self.postMessage({ type: 'error', message: err.message });
        }
        return;
      }

      if (type === 'run') {
        if (!instance || !ctrl) {
          self.postMessage({ type: 'error', message: 'Wasmが初期化されていません' });
          return;
        }
        try {
          Atomics.store(ctrl, 0, 0);
          instance.exports.main();
          self.postMessage({ type: 'done' });
        } catch (err) {
          if (err === STOP_ERROR || err?.message === 'WASM_STOPPED') {
            self.postMessage({ type: 'stopped' });
          } else {
            self.postMessage({ type: 'error', message: err.message });
          }
        }
      }
    };
  `;
}
function compileNode(node, block_data, runnerCache = new Map()) {
  const bytes = [];
  const emit = (...b) => bytes.push(...b);
  const emitI32 = (n) => bytes.push(0x41, ...encodeSignedLEB128(n | 0));
  const emitF64 = (n) => bytes.push(0x44, ...encodeF64(Number(n)));
  if ('args' in node) {
    const compiledArgs = node.args.map(arg => compileNode(arg, block_data, runnerCache));
    const def = block_data[node.name];
    if (!def || !def.code) {
      throw new Error(`[Line ${node.line}] 未定義のブロック、またはcodeがありません: ${node.name}`);
    }
    let runner = runnerCache.get(node.name);
    if (!runner) {
      runner = new Function(
        'emit', 'args', 'node',
        'encodeSignedLEB128', 'encodeUnsignedLEB128', 'encodeF64',
        'emitI32', 'emitF64',
        def.code
      );
      runnerCache.set(node.name, runner);
    }
    runner(
      emit, compiledArgs, node,
      encodeSignedLEB128, encodeUnsignedLEB128, encodeF64,
      emitI32, emitF64
    );
    return bytes;
  }
  if ('name' in node && node.name !== '' && !isNaN(Number(node.name))) {
    const num = Number(node.name);
    emitF64(num);
    return bytes;
  }
  if ('value' in node) {
    return bytes;
  }
  return bytes;
}
//バイナリ出力ヒャッハー
function create_wasm(data, block_data) {
  const header = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  const typeSection = createSection(1, [
    0x03,
    0x60, 0x00, 0x00,
    0x60, 0x01, 0x7f, 0x00,
    0x60, 0x01, 0x7c, 0x00 
  ]);
  const importSection = createSection(2, [
    0x03,
    ...encodeString('env'), ...encodeString('mem'), 0x02, 0x03,
    ...encodeUnsignedLEB128(SHARED_MEM_INITIAL_PAGES),
    ...encodeUnsignedLEB128(SHARED_MEM_MAX_PAGES),
    ...encodeString('env'), ...encodeString('wait'), 0x00, 0x01,
    ...encodeString('env'), ...encodeString('wait_sec'), 0x00, 0x02
  ]);
  const funcSection = createSection(3, [
    0x01,
    0x00
  ]);
  const exportSection = createSection(7, [
    0x02,
    ...encodeString('mem'), 0x02, 0x00,
    ...encodeString('main'), 0x00, 0x02
  ]);
  const codeBytes = [];
  const runnerCache = new Map();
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
    ...importSection,
    ...funcSection,
    ...exportSection,
    ...codeSection
  ]);
}

//ロードと更新
async function updateWasm(newBytes) {
  if (wasmWorker) {
    wasmWorker.terminate();
    wasmWorker = null;
  }
  if (wasmWorkerUrl) {
    URL.revokeObjectURL(wasmWorkerUrl);
    wasmWorkerUrl = null;
  }
  wasm = null;
  const bytes = newBytes instanceof Uint8Array ? newBytes : new Uint8Array(newBytes);
  sharedMemory = new WebAssembly.Memory({
    initial: SHARED_MEM_INITIAL_PAGES,
    maximum: SHARED_MEM_MAX_PAGES,
    shared: true
  });
  controlBuffer = new SharedArrayBuffer(4);
  const ctrlView = new Int32Array(controlBuffer);
  Atomics.store(ctrlView, 0, 0);
  const blob = new Blob([createWorkerScript()], { type: 'application/javascript' });
  wasmWorkerUrl = URL.createObjectURL(blob);
  const worker = new Worker(wasmWorkerUrl);
  wasmWorker = worker;
  await new Promise((resolve, reject) => {
    const onMessage = (e) => {
      if (e.data.type === 'ready') {
        worker.removeEventListener('message', onMessage);
        resolve();
      } else if (e.data.type === 'error') {
        worker.removeEventListener('message', onMessage);
        reject(new Error(e.data.message));
      }
    };
    worker.addEventListener('message', onMessage);
    worker.postMessage({
      type: 'init',
      bytes,
      memory: sharedMemory,
      control: controlBuffer
    });
  });
  worker.addEventListener('message', (e) => {
    if (e.data.type === 'error') {
      console.error('[Wasm Worker Error]', e.data.message);
    }
  });
  wasm = {
    exports: {
      mem: sharedMemory,
      main: () => {
        Atomics.store(ctrlView, 0, 0);
        worker.postMessage({ type: 'run' });
      }
    },
    stop: () => {
      Atomics.store(ctrlView, 0, 1);
      Atomics.notify(ctrlView, 0);
    },
    terminate: () => {
      worker.terminate();
      if (wasmWorker === worker) wasmWorker = null;
    }
  };
  return wasm;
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
