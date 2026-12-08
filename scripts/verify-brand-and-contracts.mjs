import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_TARGETS = [
  'src',
  'src-tauri/src',
  'src-tauri/tauri.conf.json',
  'public',
  'index.html',
  'package.json',
];

const TEXT_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css', '.json', '.rs', '.html', '.md', '.toml',
]);

const VENDOR_ENDPOINT_ALLOWLIST = new Set([
  'src/components/settings/DreaminaSection.tsx',
  'src-tauri/src/commands/dreamina.rs',
]);

const FORBIDDEN_PATH_RE = new RegExp('\\x6a\\x69\\x61\\x6e\\x79\\x69\\x6e\\x67|\\x6a\\x79\\x68\\x75\\x62', 'i');
const VENDOR_DOMAIN_RE = new RegExp('(?:dreamina|jimeng)\\.\\x6a\\x69\\x61\\x6e\\x79\\x69\\x6e\\x67\\.com', 'gi');
const FORBIDDEN_TOKEN_PATTERNS = [
  { name: 'legacy-app-identifier', re: new RegExp('\\x6a\\x69\\x61\\x6e\\x79\\x69\\x6e\\x67', 'i') },
  { name: 'legacy-hub-identifier', re: new RegExp('\\x6a\\x79\\x68\\x75\\x62', 'i') },
  { name: 'cn-brand-term', re: /\u526a\u6620/ },
  { name: 'design-brand-term', re: new RegExp('minimax\\s+\\x64\\x65\\x73\\x69\\x67\\x6e', 'i') },
];

function collectFiles(relTarget, out) {
  const abs = path.join(ROOT, relTarget);
  if (!fs.existsSync(abs)) return;
  const stat = fs.statSync(abs);
  if (stat.isFile()) {
    out.push(relTarget.replace(/\\/g, '/'));
    return;
  }
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'target' || entry.name === 'dist') continue;
    const childRel = `${relTarget}/${entry.name}`.replace(/\\/g, '/');
    if (entry.isDirectory()) {
      collectFiles(childRel, out);
    } else if (TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      out.push(childRel);
    }
  }
}

const files = [];
for (const target of SCAN_TARGETS) collectFiles(target, files);

const pathViolations = [];
const contentViolations = [];
const contractViolations = [];

for (const rel of files) {
  if (FORBIDDEN_PATH_RE.test(rel)) {
    pathViolations.push(rel);
  }
  const raw = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i];
    if (VENDOR_ENDPOINT_ALLOWLIST.has(rel)) {
      line = line.replace(VENDOR_DOMAIN_RE, 'VENDOR_ENDPOINT_ALLOWED');
    }
    for (const rule of FORBIDDEN_TOKEN_PATTERNS) {
      if (rule.re.test(line)) {
        contentViolations.push({ file: rel, line: i + 1, rule: rule.name, snippet: lines[i].trim().slice(0, 140) });
      }
    }
  }
}

const addNodeMenuPath = path.join(ROOT, 'src/features/canvas/menus/AddNodeMenu.tsx');
if (fs.existsSync(addNodeMenuPath)) {
  const menuText = fs.readFileSync(addNodeMenuPath, 'utf8');
  if (menuText.includes('本地文档 (PDF/Word)') || menuText.includes("annotationKind: 'file'")) {
    contractViolations.push('AddNodeMenu.tsx still exposes standalone local-document node entry or annotationKind="file".');
  }
}

const charGroupPath = path.join(ROOT, 'src/features/canvas/nodes/CharacterGroupNode.tsx');
if (fs.existsSync(charGroupPath)) {
  const charText = fs.readFileSync(charGroupPath, 'utf8');
  if (charText.includes('data-testid="canvas-replace-pick-banner"')) {
    contractViolations.push('CharacterGroupNode.tsx still embeds replace-pick banner inside character card instead of viewport HUD.');
  }
}

const canvasPath = path.join(ROOT, 'src/features/canvas/Canvas.tsx');
if (fs.existsSync(canvasPath)) {
  const canvasText = fs.readFileSync(canvasPath, 'utf8');
  if (!canvasText.includes('CanvasSelectionPromptBar')) {
    contractViolations.push('Canvas.tsx does not mount viewport-level CanvasSelectionPromptBar.');
  }
}

const summary = {
  scannedFiles: files.length,
  pathViolations: pathViolations.length,
  contentViolations: contentViolations.length,
  contractViolations: contractViolations.length,
};

console.log(JSON.stringify(summary));

if (pathViolations.length || contentViolations.length || contractViolations.length) {
  if (pathViolations.length) {
    console.error('Path violations:\n  ' + pathViolations.join('\n  '));
  }
  if (contentViolations.length) {
    console.error(
      'Content violations (first 25):\n  '
        + contentViolations
          .slice(0, 25)
          .map((v) => `${v.file}:${v.line} [${v.rule}] ${v.snippet}`)
          .join('\n  '),
    );
  }
  if (contractViolations.length) {
    console.error('Contract violations:\n  ' + contractViolations.join('\n  '));
  }
  process.exit(1);
}
