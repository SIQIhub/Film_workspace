const MEDIA_RE = /\{\{media:[^}]+\}\}/g;
const ROLE_RE = /\{\{role:[^}]+\}\}/g;
const SKILL_RE = /\{\{node_skill:[^}]+\}\}/g;
const STYLE_RE = /\{\{visual_style:[^}]+\}\}/g;
const MENTION_RE = /@\[[^\]]+\]/g;
const POINT_RE = /<point\b[^>]*>[\s\S]*?<\/point>|<point\b[^>]*\/>/g;
const BBOX_RE = /<bbox\b[^>]*>[\s\S]*?<\/bbox>|<bbox\b[^>]*\/>/g;

export interface ProtectedAtomSnapshot {
  media: string[];
  role: string[];
  nodeSkill: string[];
  visualStyle: string[];
  mentions: string[];
  points: string[];
  bboxes: string[];
}

export function snapshotProtectedAtoms(text: string): ProtectedAtomSnapshot {
  return {
    media: [...text.matchAll(MEDIA_RE)].map((match) => match[0]),
    role: [...text.matchAll(ROLE_RE)].map((match) => match[0]),
    nodeSkill: [...text.matchAll(SKILL_RE)].map((match) => match[0]),
    visualStyle: [...text.matchAll(STYLE_RE)].map((match) => match[0]),
    mentions: [...text.matchAll(MENTION_RE)].map((match) => match[0]),
    points: [...text.matchAll(POINT_RE)].map((match) => match[0]),
    bboxes: [...text.matchAll(BBOX_RE)].map((match) => match[0]),
  };
}

function multisetEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const remaining = [...right];
  for (const item of left) {
    const index = remaining.indexOf(item);
    if (index < 0) return false;
    remaining.splice(index, 1);
  }
  return true;
}

export function validateProtectedAtoms(before: string, after: string): { ok: true } | { ok: false; message: string } {
  const source = snapshotProtectedAtoms(before);
  const next = snapshotProtectedAtoms(after);
  const checks: Array<[string, readonly string[], readonly string[]]> = [
    ['{{media:...}}', source.media, next.media],
    ['{{role:...}}', source.role, next.role],
    ['{{node_skill:...}}', source.nodeSkill, next.nodeSkill],
    ['{{visual_style:...}}', source.visualStyle, next.visualStyle],
    ['@[...]', source.mentions, next.mentions],
    ['<point>', source.points, next.points],
    ['<bbox>', source.bboxes, next.bboxes],
  ];
  for (const [label, a, b] of checks) {
    if (!multisetEqual(a, b)) {
      return { ok: false, message: `提示词润色不得破坏受保护原子 ${label}。` };
    }
  }
  return { ok: true };
}

/** Restore missing protected atoms from the original prompt into the optimized text. */
export function mergeProtectedAtoms(original: string, optimized: string): string {
  const source = snapshotProtectedAtoms(original);
  const next = snapshotProtectedAtoms(optimized);
  const missing = [
    ...source.media.filter((token) => !next.media.includes(token)),
    ...source.role.filter((token) => !next.role.includes(token)),
    ...source.nodeSkill.filter((token) => !next.nodeSkill.includes(token)),
    ...source.visualStyle.filter((token) => !next.visualStyle.includes(token)),
    ...source.mentions.filter((token) => !next.mentions.includes(token)),
    ...source.points.filter((token) => !next.points.includes(token)),
    ...source.bboxes.filter((token) => !next.bboxes.includes(token)),
  ];
  if (!missing.length) return optimized;
  const spacer = optimized.trim().length ? '\n\n' : '';
  return `${optimized}${spacer}${missing.join(' ')}`.trim();
}