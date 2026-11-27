import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(__dirname, '..');

function stripCommentsPreserveLines(source) {
  const out = [];
  const n = source.length;
  let i = 0;

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === '/' && next === '/') {
      while (i < n && source[i] !== '\n') {
        out.push(' ');
        i++;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      out.push(' ', ' ');
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        out.push(source[i] === '\n' ? '\n' : ' ');
        i++;
      }
      if (i < n) {
        out.push(' ', ' ');
        i += 2;
      }
      continue;
    }

    if (ch === '\'' || ch === '"' || ch === '`') {
      const quote = ch;
      out.push(quote);
      i++;
      while (i < n) {
        const c = source[i];
        if (c === '\\') {
          out.push(' ');
          i++;
          if (i < n) {
            out.push(source[i] === '\n' ? '\n' : ' ');
            i++;
          }
          continue;
        }
        if (c === quote) {
          out.push(quote);
          i++;
          break;
        }
        out.push(c === '\n' ? '\n' : ' ');
        i++;
      }
      continue;
    }

    out.push(ch);
    i++;
  }

  return out.join('');
}

function indexToLineCol(text, index) {
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < index; i++) {
    if (text[i] === '\n') {
      line++;
      lastNl = i;
    }
  }
  return { line, col: index - lastNl };
}

function extractCallArgs(text, openParenIdx) {
  const args = [];
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let curStart = openParenIdx + 1;
  let i = openParenIdx;
  const n = text.length;

  while (i < n) {
    const ch = text[i];
    if (ch === '\'' || ch === '"' || ch === '`') {
      const q = ch;
      i++;
      while (i < n) {
        if (text[i] === '\\') {
          i += 2;
          continue;
        }
        if (text[i] === q) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    if (ch === '(') depthParen++;
    else if (ch === ')') {
      depthParen--;
      if (depthParen === 0) {
        args.push(text.slice(curStart, i).trim());
        return args;
      }
    } else if (ch === '{') depthBrace++;
    else if (ch === '}') depthBrace--;
    else if (ch === '[') depthBracket++;
    else if (ch === ']') depthBracket--;
    else if (ch === ',' && depthParen === 1 && depthBrace === 0 && depthBracket === 0) {
      args.push(text.slice(curStart, i).trim());
      curStart = i + 1;
    }
    i++;
  }

  return args;
}

export function scanEvalCallersContent(content, filePath = '<memory>') {
  const stripped = stripCommentsPreserveLines(String(content || ''));
  const violations = [];
  const re = /\.eval\s*\(/g;
  let match;

  while ((match = re.exec(stripped)) !== null) {
    const openParenIdx = match.index + match[0].length - 1;
    const args = extractCallArgs(stripped, openParenIdx);
    if (args.length >= 2 && /^['"`]/.test(args[1])) {
      const { line, col } = indexToLineCol(stripped, match.index);
      violations.push({
        file: filePath,
        line,
        col,
        what: `Suspicious .eval(arg1, stringLiteral) call at ${filePath}:${line}:${col}`,
        why: 'WebHarnessClient.eval(js, opts) expects JS code as arg 1 and options object { tabId } as arg 2; passing (tabId, jsString) executes tabId as code.',
        fix: 'Swap arguments to client.eval(jsCode, { tabId }) with options object as arg 2.',
      });
    }
  }

  return violations;
}

function walkJsFiles(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'target') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkJsFiles(full, acc);
    } else if (entry.isFile() && /\.(js|mjs)$/i.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

export function runCheckEvalCallers(rootDir = DEFAULT_ROOT) {
  const start = performance.now();
  const files = [
    ...walkJsFiles(path.join(rootDir, 'web-harness')),
    ...walkJsFiles(path.join(rootDir, 'sensors')),
    ...walkJsFiles(path.join(rootDir, 'test')),
  ];

  const violations = [];
  for (const fullPath of files) {
    const rel = path.relative(rootDir, fullPath).replace(/\\/g, '/');
    const content = fs.readFileSync(fullPath, 'utf8');
    violations.push(...scanEvalCallersContent(content, rel));
  }

  return {
    ok: violations.length === 0,
    checkedFiles: files.length,
    violations,
    durationMs: Math.round(performance.now() - start),
  };
}

export function formatFindings(violations) {
  return violations
    .map((v) => `[WHAT] ${v.what}\n[WHY]  ${v.why}\n[FIX]  ${v.fix}`)
    .join('\n\n');
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const res = runCheckEvalCallers(DEFAULT_ROOT);
  if (!res.ok) {
    console.error(formatFindings(res.violations));
    process.exit(1);
  }
  console.log(`check-eval-callers: OK (${res.checkedFiles} files, ${res.durationMs}ms)`);
}
