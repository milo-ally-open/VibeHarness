export const pythonWorker = `
import socket, sys, json, ast, io, contextlib, traceback, asyncio, inspect
s = socket.create_connection(('127.0.0.1', PORT), timeout=15)
s.settimeout(None)
f = s.makefile('rw', encoding='utf-8', newline='\\n')
def send(value):
    f.write(json.dumps(value, ensure_ascii=True) + '\\n')
    f.flush()
send({'token': TOKEN})
scope = {'__name__': '__main__'}
loop = asyncio.new_event_loop()
asyncio.set_event_loop(loop)
class BoundedOutput(io.StringIO):
    def write(self, value):
        remaining = max(0, 1000000 - self.tell())
        super().write(value[:remaining])
        return len(value)
def evaluate(code):
    value = eval(code, scope)
    return loop.run_until_complete(value) if inspect.isawaitable(value) else value
for line in f:
    try:
        req = json.loads(line)
        out, err = BoundedOutput(), BoundedOutput()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                tree = ast.parse(req['code'], mode='exec')
                last = tree.body.pop() if tree.body and isinstance(tree.body[-1], ast.Expr) else None
                flags = ast.PyCF_ALLOW_TOP_LEVEL_AWAIT
                evaluate(compile(tree, '<python_repl>', 'exec', flags=flags))
                value = evaluate(compile(ast.Expression(last.value), '<python_repl>', 'eval', flags=flags)) if last else None
                if value is not None: print(repr(value))
                failed = False
            except BaseException:
                traceback.print_exc()
                failed = True
        send({'id': req['id'], 'stdout': out.getvalue()[:1000000], 'stderr': err.getvalue()[:1000000], 'failed': failed})
    except BaseException:
        break
`;

export const nodeWorker = `
const net = require('node:net'), repl = require('node:repl'), rl = require('node:readline');
const util = require('node:util'), path = require('node:path'), mod = require('node:module');
const {PassThrough, Writable} = require('node:stream');
const {Console} = require('node:console');
const socket = net.connect(PORT, '127.0.0.1');
const send = value => socket.write(JSON.stringify(value) + '\\n');
socket.on('connect', () => send({token: TOKEN}));
socket.on('error', () => process.exit(1));
let stdout = '', stderr = '';
const log = (...args) => { stdout = (stdout + util.format(...args) + '\\n').slice(0, 1000000); };
const error = (...args) => { stderr = (stderr + util.format(...args) + '\\n').slice(0, 1000000); };
const capture = append => new Writable({write(chunk, encoding, done) { append(chunk.toString()); done(); }});
const consoleOut = capture(text => { stdout = (stdout + text).slice(0, 1000000); });
const consoleErr = capture(text => { stderr = (stderr + text).slice(0, 1000000); });
const sink = new PassThrough(); sink.resume();
const engine = repl.start({prompt: '', input: new PassThrough(), output: sink, terminal: false});
const scope = engine.context;
scope.console = new Console({stdout: consoleOut, stderr: consoleErr});
scope.require = mod.createRequire(path.join(process.cwd(), '__repl__.cjs'));
const lines = rl.createInterface({input: socket});
let queue = Promise.resolve();
lines.on('line', line => {
  queue = queue.then(async () => {
    const req = JSON.parse(line);
    stdout = ''; stderr = '';
    let failed = false;
    try {
      const value = await new Promise((resolve, reject) => {
        // Node's default REPL evaluator reports runtime exceptions through its domain.
        const fail = err => { engine._domain.removeListener('error', fail); reject(err); };
        engine._domain.once('error', fail);
        engine.eval(req.code + '\\n', scope, 'nodejs_repl.js', (err, result) => {
          engine._domain.removeListener('error', fail);
          if (err) reject(err); else resolve(result);
        });
      });
      if (value !== undefined) log(util.inspect(value, {depth: 6}));
    } catch (e) { failed = true; error(e && e.stack || String(e)); }
    send({id: req.id, stdout: stdout.slice(0, 1000000), stderr: stderr.slice(0, 1000000), failed});
  }).catch(() => socket.destroy());
});
`;

export function workerCommand(language: "python" | "node", port: number, token: string): string {
  const source = `const TOKEN = ${JSON.stringify(token)}; const PORT = ${port};\n`;
  // Python uses its own assignment syntax.
  const program = language === "python"
    ? `TOKEN = ${JSON.stringify(token)}\nPORT = ${port}\n` + pythonWorker
    : source + nodeWorker;
  const encoded = Buffer.from(program).toString("base64");
  return language === "python"
    ? `python -c "exec(__import__('base64').b64decode('${encoded}'))"`
    : `node -e "eval(Buffer.from('${encoded}', 'base64').toString())"`;
}
