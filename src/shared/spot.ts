export const AMBIGUOUS_ROLE_WORDS = new Set([
  'sensei', 'teacher', 'coach', 'master', 'professor', 'doctor', 'doc', 'mentor',
  'captain', 'commander', 'general', 'lieutenant', 'chief', 'boss', 'president', 'leader',
  'king', 'queen', 'prince', 'princess', 'lord', 'lady', 'elder',
  'brother', 'sister', 'bro', 'sis', 'dad', 'mom', 'father', 'mother', 'aniki',
  'senpai', 'kohai', 'kouhai', 'rival', 'stranger',
  'sir', 'madam', 'miss', 'mister', 'mr', 'mrs', 'ms',
  'boy', 'girl', 'man', 'woman', 'kid', 'guy',
  // KR/JP/CN kinship & role titles
  'hyung', 'hyungnim', 'hyung nim', 'noona', 'oppa', 'unnie', 'sunbae', 'sunbaenim', 'hoobae',
  'ahjussi', 'ahjumma', 'halmeoni',
  'nii', 'niisan', 'nii san', 'oniichan', 'onii chan', 'oniisan', 'onii san',
  'neesan', 'nee san', 'oneechan', 'onee chan', 'oyaji', 'jiji', 'baachan', 'baa chan',
  'taichou', 'shishou', 'danna', 'ojousama', 'ojou sama', 'hokage',
  'shixiong', 'shijie', 'senior brother', 'senior sister', 'young master', 'patriarch', 'sect leader',
]);

const POSSESSIVE_END_RE = /['’`]s$/i;
const HONORIFIC_RE = /[-–\s]+(san|kun|chan|sama|sensei|senpai|dono|shi)$/i;

export function normalizeSeriesKey(title: string): string {
  const cleaned = title
    .toLowerCase()
    .replace(/^read\s+(?=\S)/i, '')
    .replace(/\b(chapter|ch\.?|episode|ep\.?)\s*\d+(\.\d+)?.*$/i, '')
    .replace(/\bvol(?:ume)?\.?\s*\d+(?:\.\d+)?\b/gi, '')
    .replace(/\s*[-–—|:]\s*(comix(?:\.to)?|mangadex|atsu(?:\.moe)?|atsumaru|read\s+manga|manga\s+online).*$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return cleaned || 'unknown-series';
}

export function stripHonorifics(name: string): string {
  let current = name.trim().replace(POSSESSIVE_END_RE, '').trim();
  for (let i = 0; i < 2; i++) {
    const next = current.replace(HONORIFIC_RE, '').trim();
    if (next === current || next.length < 2) break;
    current = next;
  }
  return current;
}

export function normalizeName(name: string): string {
  return stripHonorifics(name)
    .toLowerCase()
    .replace(/['’`]s\b/g, '')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isAmbiguousTitle(name: string): boolean {
  const norm = name
    .toLowerCase()
    .replace(/[-–—_]+/g, ' ')
    .replace(/[^a-z\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return AMBIGUOUS_ROLE_WORDS.has(norm);
}
