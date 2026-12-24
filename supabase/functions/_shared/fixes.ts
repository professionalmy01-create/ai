/**
 * AIRE website fix engine.
 *
 * Deterministic rules only: no model, no guessing and no invented facts.
 * One module serves the browser and the Edge Functions, so the audit rules,
 * the approval rules and the verification rules cannot drift.
 */
import type {
  FixAction,
  FixApproval,
  FixProposal,
  FixPublication,
  FixRiskLevel,
  FixSeverity,
  FixVerification,
  FixVerificationRule,
  Role,
  VerificationCheck,
  WebsiteAdapterId,
  WebsiteFinding,
} from './types.ts';
import type { PublicPageRead } from './siteScan.ts';
import { visibleText } from './siteScan.ts';

/* ------------------------------------------------------------------ */
/* Contracts                                                           */
/* ------------------------------------------------------------------ */

export interface DetectedFixSeed {
  finding_code: string;
  title: string;
  description: string;
  severity: FixSeverity;
  original_content: string;
  recommended_correction: string;
  evidence: string[];
  context: Record<string, unknown>;
}

export interface WebsiteAuditResult {
  url: string;
  finalUrl: string;
  status: number;
  ok: boolean;
  title: string;
  bytes: number;
  textLength: number;
  contentType: string;
  /** SHA-256 of the visible page text. Filled by the caller that read the page. */
  page_hash?: string;
  error?: string;
  findings: DetectedFixSeed[];
}

export interface FixDraft {
  original_content: string;
  proposed_content: string;
  explanation: string;
  reason: string;
  expected_impact: string;
  risk_level: FixRiskLevel;
  requires_user_input: boolean;
  missing_info: string[];
  verification: FixVerification;
}

export type FindingForProposal = Pick<
  WebsiteFinding,
  'finding_code' | 'original_content' | 'recommended_correction' | 'context' | 'page_url' | 'title' | 'severity'
>;

export interface DuplicateContent {
  text: string;
  count: number;
}

export interface PackageInfo {
  name: string;
  duration: string;
  price: string;
  includes: string[];
}

export interface ClaimMatch {
  id: string;
  label: string;
  phrase: string;
  original: string;
  proposed: string;
}

export interface PatchArtifact {
  adapter: WebsiteAdapterId;
  summary: string;
  patch: string;
  instructions: string[];
  direct_edit: boolean;
}

export interface LivePageSnapshot {
  url: string;
  finalUrl?: string;
  status: number;
  ok: boolean;
  html: string;
  error?: string;
}

export interface VerificationOutcome {
  status: 'passed' | 'failed' | 'inconclusive';
  checks: VerificationCheck[];
  evidence: Record<string, unknown>;
}

export interface FreshnessCheck {
  fresh: boolean;
  reason?: string;
  live_hash?: string;
}

export interface AdapterConnection {
  provider?: string;
  auth_type?: string;
  has_credential?: boolean;
  status?: string;
}

export type AdapterAction = 'patch' | 'apply' | 'deploy_preview' | 'approve_publish' | 'publish' | 'verify';

export interface AdapterCapabilities {
  /** Build a before/after patch and owner instructions. Always true. */
  patch: boolean;
  /** Write the change to the website or to a draft. Needs an authorized connection. */
  apply: boolean;
  /** Produce a preview that is not the live page. Needs an authorized connection. */
  deploy_preview: boolean;
  /** Publish to the live website. Needs an authorized connection. */
  publish: boolean;
  /** Restore the stored before content through the connection. */
  rollback: boolean;
}

export interface AdapterInfo {
  id: WebsiteAdapterId;
  label: string;
  description: string;
  /** True only when AIRE can write through an authorized connection. */
  directEditSupported: boolean;
  capabilities: AdapterCapabilities;
}

export interface CapabilityDecision {
  allowed: boolean;
  reason: string;
}

export const WEBSITE_ADAPTERS: AdapterInfo[] = [
  {
    id: 'lovable',
    label: 'Lovable project',
    description:
      'AIRE prepares a patch and step-by-step instructions for the project owner. This adapter cannot write to or publish the live site.',
    directEditSupported: false,
    capabilities: { patch: true, apply: false, deploy_preview: false, publish: false, rollback: false },
  },
  {
    id: 'react_vite',
    label: 'React / Vite website',
    description:
      'AIRE prepares a source patch and build instructions. The owner applies the patch. This adapter cannot write to or publish the live site.',
    directEditSupported: false,
    capabilities: { patch: true, apply: false, deploy_preview: false, publish: false, rollback: false },
  },
  {
    id: 'wordpress',
    label: 'WordPress site',
    description:
      'Direct editing requires an authorized WordPress integration with a stored credential, a page id and the server-side function. Without them, AIRE prepares edit instructions instead.',
    directEditSupported: true,
    capabilities: { patch: true, apply: true, deploy_preview: true, publish: true, rollback: true },
  },
];

export function adapterById(id: string): AdapterInfo | null {
  return WEBSITE_ADAPTERS.find((adapter) => adapter.id === id) ?? null;
}

export function isAdapterId(value: string): value is WebsiteAdapterId {
  return WEBSITE_ADAPTERS.some((adapter) => adapter.id === value);
}

/**
 * Direct edits are allowed only through an authorized connection that belongs
 * to the workspace. A public URL alone never proves ownership.
 */
export function canDirectEdit(adapter: WebsiteAdapterId, connection: AdapterConnection | null | undefined): boolean {
  if (adapter !== 'wordpress' || !connection) return false;
  return (
    connection.provider === 'wordpress' &&
    connection.auth_type !== 'none' &&
    Boolean(connection.has_credential) &&
    connection.status !== 'disabled'
  );
}

/**
 * Explicit capability check. An unsupported operation is rejected with a
 * reason; it is never reported as a success.
 */
export function adapterCapabilityCheck(
  adapter: WebsiteAdapterId,
  action: AdapterAction,
  connection: AdapterConnection | null | undefined,
  serverWriteAvailable = true,
): CapabilityDecision {
  const info = adapterById(adapter);
  if (!info) return { allowed: false, reason: `Unknown website platform: ${adapter}.` };
  if (action === 'patch' || action === 'verify') {
    return { allowed: true, reason: 'This step does not write to the website.' };
  }
  if (action === 'apply' && !info.capabilities.apply) {
    return {
      allowed: false,
      reason: `${info.label} cannot be edited through AIRE. Use the patch and owner instructions, then run Rescan & verify.`,
    };
  }
  if (action === 'deploy_preview' && !info.capabilities.deploy_preview) {
    return {
      allowed: false,
      reason: `${info.label} has no draft preview that AIRE can create. Use the patch and owner instructions.`,
    };
  }
  if ((action === 'approve_publish' || action === 'publish') && !info.capabilities.publish) {
    return {
      allowed: false,
      reason: `${info.label} cannot be published through AIRE. Apply the patch yourself, then run Rescan & verify.`,
    };
  }
  if (!serverWriteAvailable) {
    return {
      allowed: false,
      reason:
        'Local mode has no server-side website connection. AIRE did not write to the site. Use the patch and owner instructions, then run Rescan & verify.',
    };
  }
  if (!canDirectEdit(adapter, connection)) {
    return {
      allowed: false,
      reason:
        adapter === 'wordpress'
          ? 'Direct WordPress editing needs an authorized WordPress connection in this workspace with a stored credential and an enabled status.'
          : 'This operation needs an authorized connection to the website. A public URL alone is not proof of ownership.',
    };
  }
  return { allowed: true, reason: 'The adapter and authorized connection support this operation.' };
}

/* ------------------------------------------------------------------ */
/* Text helpers                                                        */
/* ------------------------------------------------------------------ */

export function normalizeText(value: string): string {
  return value
    .replace(/\u00a0/g, ' ')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .replace(/\s*([+×])\s*/g, '$1')
    .trim()
    .toLowerCase();
}

export function countOccurrences(haystack: string, needle: string): number {
  const target = normalizeText(needle);
  if (!target) return 0;
  let count = 0;
  let index = 0;
  while ((index = haystack.indexOf(target, index)) !== -1) {
    count += 1;
    index += target.length;
  }
  return count;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const sentences = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);

/** Placeholders such as "[To confirm: price validity]" must be resolved first. */
export function unresolvedPrompts(value: string): string[] {
  return [...value.matchAll(/\[[^\]]*(?:confirm|enter|pending|request|missing)[^\]]*\]/gi)].map((match) => match[0]);
}

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/* ------------------------------------------------------------------ */
/* Detection                                                           */
/* ------------------------------------------------------------------ */

/** Find phone numbers whose digits are mostly zeros. */
function findPlaceholderPhones(html: string, text: string): { display: string[]; telLinks: string[]; structured: string[] } {
  const display = new Set<string>();
  for (const match of text.match(/\+?\(?\d[\d\s\-().]{6,}\d/g) ?? []) {
    const digits = match.replace(/\D/g, '');
    if (digits.length < 8) continue;
    if (/0{5,}/.test(digits)) display.add(match.trim());
  }
  const telLinks = new Set<string>();
  const telRe = /href\s*=\s*["'](tel:[^"']+)["']/gi;
  let link: RegExpExecArray | null;
  while ((link = telRe.exec(html))) {
    if (/0{5,}/.test(link[1].replace(/\D/g, ''))) telLinks.add(link[1]);
  }
  const structured = new Set<string>();
  const phoneRe = /"telephone"\s*:\s*"([^"]+)"/gi;
  let phone: RegExpExecArray | null;
  while ((phone = phoneRe.exec(html))) {
    const value = phone[1];
    if (/0{4,}/.test(value.replace(/\D/g, ''))) structured.add(value);
  }
  return { display: [...display], telLinks: [...telLinks], structured: [...structured] };
}

/** Repeated paragraph, quote, list or heading content. */
export function findDuplicateContent(html: string): DuplicateContent[] {
  const blocks: string[] = [];
  const blockRe = /<(p|blockquote|li|figcaption|h2|h3|h4)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(html))) {
    const value = visibleText(match[2]);
    if (value.length >= 40) blocks.push(value);
  }
  const counts = new Map<string, DuplicateContent>();
  for (const block of blocks) {
    const key = normalizeText(block);
    const existing = counts.get(key);
    if (existing) existing.count += 1;
    else counts.set(key, { text: block, count: 1 });
  }
  return [...counts.values()].filter((item) => item.count > 1);
}

/** Broken counter figures such as "0 + Years Experience" or "0 ×7 Customer Support". */
function findBrokenCounters(text: string): { zeroPlus: string[]; zeroTimes: string[]; all: string[] } {
  const zeroPlus = [...text.matchAll(/(?<![\d.,])0\s*\+\s*([A-Za-z]+(?:\s+[A-Za-z]+){0,4})/g)].map((match) =>
    match[0].replace(/\s+/g, ' ').trim(),
  );
  const zeroTimes = [
    ...text.matchAll(/(?<![\d.,])0\s*[×x]\s*7\s+([A-Za-z]+(?:\s+[A-Za-z]+){0,3})/g),
  ].map((match) => match[0].replace(/\s+/g, ' ').trim());
  const seen = new Set<string>();
  const all = [...zeroPlus, ...zeroTimes].filter((item) => {
    if (seen.has(item)) return false;
    seen.add(item);
    return true;
  });
  return { zeroPlus, zeroTimes, all };
}

interface ClaimRule {
  id: string;
  label: string;
  phrase: string;
  pattern: RegExp;
  replacement: string;
}

/**
 * Marketing claims that need evidence before they stay on the page. Each rule
 * removes or softens the claim without adding any new fact.
 */
const CLAIM_RULES: ClaimRule[] = [
  {
    id: 'visa_approval',
    label: 'high approval track record',
    phrase: 'high approval track record',
    pattern: /\s*\bwith a high approval track record\b/gi,
    replacement: '',
  },
  {
    id: 'unbeatable',
    label: 'unbeatable value',
    phrase: 'unbeatable value',
    pattern: /,?\s*\bunbeatable value\b/gi,
    replacement: '',
  },
  {
    id: 'insider',
    label: 'insider rates',
    phrase: 'insider rates',
    pattern: /\s+\bat insider rates\b/gi,
    replacement: '',
  },
  {
    id: 'world_class',
    label: 'world-class hospitality',
    phrase: 'world-class',
    pattern: /\bworld-class\s+/gi,
    replacement: '',
  },
  {
    id: 'most_trusted',
    label: 'most trusted name',
    phrase: 'most trusted name',
    pattern: /\bmost trusted name\b/gi,
    replacement: 'trusted name',
  },
  {
    id: 'airline_claim',
    label: '500+ airlines claim',
    phrase: 'Best fares across 500+ airlines',
    pattern: /\bBest fares across 500\+ airlines,\s*domestic and international\b/gi,
    replacement: 'Flight fares across domestic and international routes',
  },
];

function findClaims(text: string): ClaimMatch[] {
  const list = sentences(text);
  const matches: ClaimMatch[] = [];
  for (const rule of CLAIM_RULES) {
    const test = new RegExp(rule.pattern.source, 'i');
    const sentence = list.find((item) => test.test(item));
    if (!sentence) continue;
    const proposed = sentence.replace(new RegExp(rule.pattern.source, 'gi'), rule.replacement).replace(/\s+([.,])/g, '$1').replace(/,\s*\./g, '.').trim();
    matches.push({
      id: rule.id,
      label: rule.label,
      phrase: rule.phrase,
      original: sentence,
      proposed: proposed !== sentence ? proposed : '',
    });
  }
  return matches;
}

function findSupportHours(text: string): { officeHours: string; officeLine: string; supportMentions: number; brokenCounter: boolean } | null {
  const office = /[A-Z][a-z]{2}\s*[–—-]\s*[A-Z][a-z]{2}\s*[·•-]\s*\d{1,2}:\d{2}\s*[–—-]\s*\d{1,2}:\d{2}/.exec(text);
  const supportMentions = [...text.matchAll(/(?<![\d.,])24\s*[×x/]\s*7/gi)].length;
  const brokenCounter = /(?<![\d.,])0\s*[×x]\s*7/i.test(text);
  if (!office || (supportMentions === 0 && !brokenCounter)) return null;
  const officeHours = office[0].replace(/\s+/g, ' ').trim();
  const lineRe = new RegExp(`Hours\\s+${escapeRegex(office[0].replace(/\s+/g, ' '))}\\s*(?:\\([^)]*\\))?`, 'i');
  const officeLine = lineRe.exec(text)?.[0]?.replace(/\s+/g, ' ').trim() ?? officeHours;
  return { officeHours, officeLine, supportMentions, brokenCounter };
}

function findFeaturedPackages(html: string): PackageInfo[] {
  const packages: PackageInfo[] = [];
  const articleRe = /<article\b[^>]*>([\s\S]*?)<\/article>/gi;
  let match: RegExpExecArray | null;
  while ((match = articleRe.exec(html))) {
    const block = match[1];
    const blockText = visibleText(block);
    const priceMatch = /Starting from\s+(₹\s?[\d,]+)/i.exec(blockText);
    if (!priceMatch) continue;
    const heading = /<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>/i.exec(block);
    if (!heading) continue;
    const name = visibleText(heading[1]);
    if (!name) continue;
    const duration = /(\d+)\s*Nights?\s*[·•-]\s*(\d+)\s*Days?/i.exec(blockText)?.[0] ?? '';
    let includes = [...block.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)]
      .map((item) => visibleText(item[1]))
      .filter(Boolean);
    if (includes.length === 0) {
      const start = blockText.indexOf(name) + name.length;
      const end = blockText.indexOf(priceMatch[0]);
      const middle = end > start ? blockText.slice(start, end).trim() : '';
      if (middle) includes = [middle];
    }
    packages.push({ name, duration: duration.replace(/\s+/g, ' ').trim(), price: priceMatch[1].replace(/\s+/g, ' ').trim(), includes });
  }
  return packages;
}

/**
 * Read one HTML document and return the six fix findings when the page shows
 * them. Every value in a finding comes from the page or from the owner.
 */
export function analyzeWebsiteForFixes(html: string, pageUrl: string, websiteUrl = pageUrl): WebsiteAuditResult {
  const text = visibleText(html);
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? '';
  const seeds: DetectedFixSeed[] = [];

  /* 1. Placeholder phone numbers */
  const phones = findPlaceholderPhones(html, text);
  if (phones.display.length + phones.telLinks.length + phones.structured.length > 0) {
    const lines = [
      ...phones.display.map((phone) => `Shown on page: ${phone}`),
      ...phones.telLinks.map((link) => `Phone link: ${link}`),
      ...phones.structured.map((phone) => `Structured data: ${phone}`),
    ];
    seeds.push({
      finding_code: 'placeholder_phone',
      title: 'Placeholder phone numbers',
      description: `${phones.display.length + phones.telLinks.length + phones.structured.length} phone entry(s) on the page are placeholders made of zeros. Visitors who call or tap them cannot reach the business.`,
      severity: 'critical',
      original_content: lines.join('\n'),
      recommended_correction:
        'Ask the owner for the verified replacement numbers. Replace every placeholder, the tel: link and the structured-data telephone value only after the owner confirms the real numbers. AIRE does not invent phone numbers.',
      evidence: [...phones.display, ...phones.telLinks, ...phones.structured],
      context: {
        placeholders: phones.display,
        tel_links: phones.telLinks,
        structured_phones: phones.structured,
      },
    });
  }

  /* 2. Broken statistics */
  const counters = findBrokenCounters(text);
  if (counters.all.length > 0) {
    seeds.push({
      finding_code: 'broken_statistics',
      title: 'Broken statistics on the page',
      description: `${counters.all.length} counter boxes show "0 +" or "0 ×7" instead of a real figure.`,
      severity: 'high',
      original_content: counters.all.join('\n'),
      recommended_correction:
        'Temporarily remove the broken counter boxes, or enter verified figures supplied by the owner. Do not guess numbers.',
      evidence: counters.all,
      context: { counters: counters.all, zero_plus: counters.zeroPlus, zero_times: counters.zeroTimes },
    });
  }

  /* 3. Duplicate testimonials */
  const duplicates = findDuplicateContent(html);
  if (duplicates.length > 0) {
    seeds.push({
      finding_code: 'duplicate_testimonials',
      title: 'Duplicate testimonials',
      description: `${duplicates.length} repeated block(s) appear more than once on the page. Duplicate testimonials look like a page error.`,
      severity: 'medium',
      original_content: duplicates.map((item) => `${item.text}  [appears ${item.count} times]`).join('\n\n'),
      recommended_correction: 'Keep one copy of each repeated testimonial and remove the extra copies.',
      evidence: duplicates.map((item) => `${item.count} copies: ${item.text.slice(0, 80)}…`),
      context: { duplicates },
    });
  }

  /* 4. Conflicting support hours */
  const hours = findSupportHours(text);
  if (hours) {
    const originalLines = [`Office hours shown: ${hours.officeLine}`];
    if (hours.supportMentions > 0) originalLines.push(`Other mentions of 24×7 support: ${hours.supportMentions}`);
    if (hours.brokenCounter) originalLines.push('Broken support counter: 0 ×7');
    seeds.push({
      finding_code: 'conflicting_support_hours',
      title: 'Conflicting support hours',
      description:
        'The page shows office hours together with a 24×7 support claim, and the counter row reads "0 ×7". Visitors cannot tell when the office is open and when support is available.',
      severity: 'high',
      original_content: originalLines.join('\n'),
      recommended_correction:
        'Separate office hours from 24×7 support availability in the same block, and remove the broken "0 ×7" counter text. Confirm the support availability with the owner.',
      evidence: [hours.officeLine, ...(hours.brokenCounter ? ['0 ×7'] : [])],
      context: {
        office_hours: hours.officeHours,
        office_line: hours.officeLine,
        support_mentions: hours.supportMentions,
        broken_counter: hours.brokenCounter,
      },
    });
  }

  /* 5. Unverified marketing claims */
  const claims = findClaims(text);
  if (claims.length > 0) {
    seeds.push({
      finding_code: 'unverified_marketing_claims',
      title: 'Unverified marketing claims',
      description: `${claims.length} marketing claim(s) on the page are not supported by evidence on the page: ${claims.map((claim) => claim.label).join(', ')}.`,
      severity: 'medium',
      original_content: claims.map((claim) => claim.original).join('\n'),
      recommended_correction:
        'Ask the owner to confirm each claim or provide evidence. Remove or soften unsupported claims only after approval. AIRE does not invent proof.',
      evidence: claims.map((claim) => `“${claim.label}” in: ${claim.original.slice(0, 90)}`),
      context: { claims },
    });
  }

  /* 6. Package pricing */
  const packages = findFeaturedPackages(html);
  if (packages.length > 0) {
    seeds.push({
      finding_code: 'package_pricing',
      title: 'Package pricing lacks clear terms',
      description: `${packages.length} featured package(s) show a starting price without price validity, exclusions or booking conditions.`,
      severity: 'medium',
      original_content: packages
        .map(
          (pkg) =>
            `${pkg.name}${pkg.duration ? ` — ${pkg.duration}` : ''} — Starting from ${pkg.price}. Shown inclusions: ${
              pkg.includes.join(', ') || 'none listed'
            }. No price validity, exclusions or booking conditions are shown.`,
        )
        .join('\n\n'),
      recommended_correction:
        'Show clear price validity, inclusions, exclusions and booking conditions for each package. Use owner-supplied values; do not invent dates, exclusions or terms.',
      evidence: packages.map((pkg) => `${pkg.name}: Starting from ${pkg.price}`),
      context: { packages },
    });
  }

  const rank: Record<FixSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 };
  seeds.sort((a, b) => rank[a.severity] - rank[b.severity]);

  return {
    url: websiteUrl,
    finalUrl: pageUrl,
    status: 200,
    ok: true,
    title,
    bytes: html.length,
    textLength: text.length,
    contentType: 'text/html',
    findings: seeds,
  };
}

/* ------------------------------------------------------------------ */
/* Proposal generation                                                 */
/* ------------------------------------------------------------------ */

function presentLineRules(originalContent: string, proposedContent: string): FixVerificationRule[] {
  const original = normalizeText(originalContent);
  const rules: FixVerificationRule[] = [];
  const seen = new Set<string>();
  for (const rawLine of proposedContent.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.length < 6) continue;
    if (unresolvedPrompts(line).length > 0) continue;
    const normalized = normalizeText(line);
    if (!normalized || seen.has(normalized)) continue;
    // A line that is unchanged from the original does not need a new check.
    if (original.includes(normalized)) continue;
    seen.add(normalized);
    rules.push({ type: 'present', text: line, label: `Updated text present: ${line.slice(0, 48)}` });
  }
  return rules;
}

/** Build the live-page checks for a proposal. Recomputed when the user edits it. */
export function buildVerificationRules(
  finding: Pick<WebsiteFinding, 'finding_code' | 'original_content' | 'context'>,
  proposedContent: string,
): FixVerification {
  const context = finding.context ?? {};
  const rules: FixVerificationRule[] = [];
  const normalizedProposed = normalizeText(proposedContent);

  switch (finding.finding_code) {
    case 'placeholder_phone': {
      const placeholders = [...stringList(context.placeholders), ...stringList(context.structured_phones)];
      for (const placeholder of placeholders) {
        rules.push({
          type: 'absent',
          text: placeholder,
          label: `Placeholder phone number removed: ${placeholder}`,
        });
      }
      const telLinks = stringList(context.tel_links);
      for (const link of telLinks) rules.push({ type: 'absent', text: link, label: `Placeholder phone link removed: ${link}` });
      // Any real replacement number written by the user must appear on the page.
      const newNumbers = new Set<string>();
      for (const match of proposedContent.match(/\+?\(?\d[\d\s\-().]{6,}\d/g) ?? []) {
        const digits = match.replace(/\D/g, '');
        if (digits.length < 8 || /0{5,}/.test(digits)) continue;
        if (normalizeText(finding.original_content ?? '').includes(normalizeText(match))) continue;
        newNumbers.add(match.trim());
      }
      for (const number of newNumbers) {
        rules.push({ type: 'present', text: number, label: `Verified phone number shown: ${number}` });
      }
      break;
    }
    case 'broken_statistics': {
      rules.push({
        type: 'pattern_absent',
        pattern: '(?<![\\d.,])0\\s*\\+',
        flags: 'i',
        label: 'No "0 +" counter values remain',
      });
      rules.push({
        type: 'pattern_absent',
        pattern: '(?<![\\d.,])0\\s*[×x]\\s*7',
        flags: 'i',
        label: 'No "0 ×7" counter value remains',
      });
      rules.push(...presentLineRules(finding.original_content, proposedContent));
      break;
    }
    case 'duplicate_testimonials': {
      const duplicates = Array.isArray(context.duplicates) ? (context.duplicates as DuplicateContent[]) : [];
      for (const duplicate of duplicates) {
        rules.push({
          type: 'max_count',
          text: duplicate.text,
          max: 1,
          label: `One copy only: ${duplicate.text.slice(0, 48)}…`,
        });
      }
      break;
    }
    case 'conflicting_support_hours': {
      rules.push({
        type: 'pattern_absent',
        pattern: '(?<![\\d.,])0\\s*[×x]\\s*7',
        flags: 'i',
        label: 'Broken "0 ×7" text removed',
      });
      rules.push(...presentLineRules(finding.original_content, proposedContent));
      break;
    }
    case 'unverified_marketing_claims': {
      const claims = Array.isArray(context.claims) ? (context.claims as ClaimMatch[]) : [];
      for (const claim of claims) {
        if (!normalizedProposed.includes(normalizeText(claim.phrase))) {
          rules.push({ type: 'absent', text: claim.phrase, label: `Unverified claim removed: ${claim.label}` });
        }
      }
      rules.push(...presentLineRules(finding.original_content, proposedContent));
      break;
    }
    case 'package_pricing': {
      for (const label of ['Includes', 'Excludes', 'Price validity', 'Booking conditions']) {
        rules.push({ type: 'present', text: label, label: `Pricing term shown: ${label}` });
      }
      rules.push(...presentLineRules(finding.original_content, proposedContent));
      break;
    }
    default: {
      rules.push(...presentLineRules(finding.original_content, proposedContent));
    }
  }

  return { rules };
}

/**
 * Generate a proposed correction for a finding. When a fact is unknown, the
 * draft leaves the original unchanged or marks the unknown value for the user.
 */
export function generateProposalForFinding(finding: FindingForProposal): FixDraft {
  const context = finding.context ?? {};
  let draft: Omit<FixDraft, 'verification'>;

  switch (finding.finding_code) {
    case 'placeholder_phone': {
      draft = {
        original_content: finding.original_content,
        proposed_content: finding.original_content,
        explanation:
          'AIRE found phone numbers made of zeros and left them unchanged because the real numbers are not known.',
        reason:
          'Publishing a guessed number would send customers to the wrong place. The owner must supply the verified numbers first.',
        expected_impact: 'Visitors can reach the business when they call or tap each phone link.',
        risk_level: 'high',
        requires_user_input: true,
        missing_info: [
          'Verified replacement number for each placeholder phone number',
          'Confirmed number for the tel: link and the structured-data telephone value',
          'Whether the existing WhatsApp number on the page is an approved contact number',
        ],
      };
      break;
    }
    case 'broken_statistics': {
      draft = {
        original_content: finding.original_content,
        proposed_content: '',
        explanation:
          'The counter boxes show "0 +" and "0 ×7" because the figures never loaded. The proposal removes the broken counter row until verified figures exist.',
        reason: 'Zero counters make the business look inactive. Guessing figures would be false.',
        expected_impact: 'Removes the visible placeholders and keeps trust. Verified figures can be added later.',
        risk_level: 'low',
        requires_user_input: false,
        missing_info: ['Optional: verified figures for years in business, happy travellers, tour packages and support availability.'],
      };
      break;
    }
    case 'duplicate_testimonials': {
      const duplicates = Array.isArray(context.duplicates) ? (context.duplicates as DuplicateContent[]) : [];
      draft = {
        original_content: finding.original_content,
        proposed_content: duplicates.map((item) => item.text).join('\n\n'),
        explanation: `${duplicates.length} testimonial block(s) repeat on the page. The proposal keeps one copy of each block.`,
        reason: 'Repeated testimonials look like a page error and reduce trust.',
        expected_impact: 'The testimonial section reads cleanly and every testimonial stays available once.',
        risk_level: 'low',
        requires_user_input: false,
        missing_info: [],
      };
      break;
    }
    case 'conflicting_support_hours': {
      const officeHours = String(context.office_hours ?? '').trim() || 'Office hours to confirm';
      draft = {
        original_content: finding.original_content,
        proposed_content: `Office hours: ${officeHours}\nSupport availability: 24×7`,
        explanation:
          'The page shows office hours and 24×7 support in one line, and the counter row reads "0 ×7". The proposal separates office hours from support availability.',
        reason: 'Visitors cannot tell when the office is open and when support is available. Clear hours reduce missed calls.',
        expected_impact: 'Office hours and support availability are clear and consistent in the footer block.',
        risk_level: 'low',
        requires_user_input: false,
        missing_info: ['Confirm that 24×7 support availability is accurate, and update the hours if it is not.'],
      };
      break;
    }
    case 'unverified_marketing_claims': {
      const claims = Array.isArray(context.claims) ? (context.claims as ClaimMatch[]) : [];
      const proposed = claims
        .map((claim) => claim.proposed)
        .filter(Boolean)
        .join('\n');
      draft = {
        original_content: finding.original_content,
        proposed_content: proposed || finding.original_content,
        explanation: `${claims.length} marketing claim(s) have no supporting evidence on the page. The proposal removes or softens them; unsupported claims change only after approval.`,
        reason: 'Unsupported superlatives can mislead customers and create advertising risk.',
        expected_impact: 'The copy stays accurate and keeps the service description without unprovable claims.',
        risk_level: 'medium',
        requires_user_input: false,
        missing_info: ['Confirm each flagged claim with evidence, or keep the neutral wording.'],
      };
      break;
    }
    case 'package_pricing': {
      const packages = Array.isArray(context.packages) ? (context.packages as PackageInfo[]) : [];
      const blocks = packages.map((pkg) => {
        const includes = pkg.includes.length
          ? pkg.includes.join(', ')
          : '[To confirm: what the package includes]';
        return [
          `${pkg.name}${pkg.duration ? ` — ${pkg.duration}` : ''}`,
          `From ${pkg.price} per person`,
          `Includes: ${includes}`,
          'Excludes: [To confirm: what the price does not cover]',
          'Price validity: [To confirm: until which date this price is valid]',
          'Booking conditions: [To confirm: deposit, payment and cancellation terms]',
        ].join('\n');
      });
      draft = {
        original_content: finding.original_content,
        proposed_content: blocks.join('\n\n') || finding.original_content,
        explanation:
          'Featured packages show starting prices and partial inclusions. The proposal adds clear price validity, inclusions, exclusions and booking conditions. Unknown values are marked for the owner.',
        reason:
          'Visitors need to know what the price includes, what it excludes, how long it is valid and the booking terms before they commit.',
        expected_impact: 'Fewer pricing surprises and fewer support questions. Expectations are clear before booking.',
        risk_level: 'medium',
        requires_user_input: true,
        missing_info: [
          'Price validity for each package',
          'Exclusions for each package',
          'Booking conditions: deposit, payment and cancellation terms',
        ],
      };
      break;
    }
    default: {
      draft = {
        original_content: finding.original_content,
        proposed_content: finding.original_content,
        explanation: 'AIRE has no automatic correction rule for this finding. Write the correction yourself.',
        reason: 'The recommended correction needs human judgement.',
        expected_impact: 'The page content matches the owner review.',
        risk_level: 'medium',
        requires_user_input: true,
        missing_info: ['Write the corrected content from the recommended correction.'],
      };
    }
  }

  return { ...draft, verification: buildVerificationRules(finding, draft.proposed_content) };
}

/** Reasons that block approval until the user resolves them. */
export function proposalApprovalBlockers(
  finding: Pick<WebsiteFinding, 'finding_code' | 'original_content'>,
  proposal: Pick<FixProposal, 'proposed_content' | 'original_content' | 'requires_user_input'>,
): string[] {
  const blockers: string[] = [];
  const unresolved = unresolvedPrompts(proposal.proposed_content);
  if (unresolved.length > 0) {
    blockers.push(`Fill in or remove the placeholders before approval: ${unresolved.join(', ')}.`);
  }
  if (proposal.requires_user_input && normalizeText(proposal.proposed_content) === normalizeText(proposal.original_content)) {
    blockers.push('This fix needs verified information from you before approval. Edit the proposal and enter the verified values.');
  }
  if (!proposal.proposed_content.trim() && finding.finding_code !== 'broken_statistics') {
    blockers.push('Enter the corrected content before approval.');
  }
  if (finding.finding_code === 'package_pricing') {
    const normalized = normalizeText(proposal.proposed_content);
    for (const label of ['includes', 'excludes', 'price validity', 'booking conditions']) {
      if (!normalized.includes(label)) blockers.push(`The package proposal must state ${label}.`);
    }
  }
  return blockers;
}

/* ------------------------------------------------------------------ */
/* Live verification                                                   */
/* ------------------------------------------------------------------ */

function regexCount(text: string, pattern: string, flags = 'i'): number {
  const safeFlags = flags.includes('g') ? flags : `${flags}g`;
  const re = new RegExp(pattern, safeFlags);
  return [...text.matchAll(re)].length;
}

/**
 * Inspect the live page against the proposal checks. The verification result
 * comes from this read, never from the fact that a change was applied.
 */
export function evaluateFixVerification(
  finding: Pick<WebsiteFinding, 'finding_code' | 'original_content' | 'context' | 'page_url'> & { page_hash?: string },
  proposal: Pick<FixProposal, 'proposed_content' | 'original_content' | 'verification'>,
  live: PublicPageRead | LivePageSnapshot,
): VerificationOutcome {
  const checkedAt = new Date().toISOString();
  const checkedUrl = live.finalUrl || live.url;
  const baseEvidence: Record<string, unknown> = {
    requested_url: finding.page_url,
    checked_url: checkedUrl,
    http_status: live.status,
    checked_at: checkedAt,
    note: 'Verification inspects the live website. An applied change is not proof of success.',
  };

  if (live.error || !live.ok || live.status < 200 || live.status >= 400 || !live.html) {
    const reason = live.error || `The live page answered HTTP ${live.status || 0}.`;
    return {
      status: 'failed',
      checks: [
        {
          name: 'Live page read',
          expected: 'HTTP 200 with HTML',
          actual: live.status ? `HTTP ${live.status}` : 'no response',
          passed: false,
          detail: reason,
        },
      ],
      evidence: { ...baseEvidence, error: reason },
    };
  }

  const html = live.html;
  const text = visibleText(html);
  const normalized = normalizeText(text);
  const rules = proposal.verification?.rules?.length
    ? proposal.verification.rules
    : buildVerificationRules(finding, proposal.proposed_content).rules;
  const checks: VerificationCheck[] = [];

  for (const rule of rules) {
    if (rule.type === 'absent') {
      const count = countOccurrences(normalized, rule.text);
      checks.push({
        name: rule.label ?? `Text removed: ${rule.text.slice(0, 60)}`,
        expected: 'not found',
        actual: count === 0 ? 'not found' : `found ${count} time(s)`,
        passed: count === 0,
        detail: count === 0 ? undefined : 'The original content is still on the live page.',
      });
    } else if (rule.type === 'present') {
      const count = countOccurrences(normalized, rule.text);
      checks.push({
        name: rule.label ?? `Text present: ${rule.text.slice(0, 60)}`,
        expected: 'found',
        actual: count > 0 ? `found ${count} time(s)` : 'not found',
        passed: count > 0,
        detail: count > 0 ? undefined : 'The corrected content was not found on the live page.',
      });
    } else if (rule.type === 'max_count') {
      const count = countOccurrences(normalized, rule.text);
      checks.push({
        name: rule.label ?? `At most ${rule.max} copy of: ${rule.text.slice(0, 48)}`,
        expected: `at most ${rule.max}`,
        actual: `found ${count} time(s)`,
        passed: count <= rule.max,
        detail: count <= rule.max ? undefined : 'The repeated content is still on the live page.',
      });
    } else if (rule.type === 'pattern_absent') {
      const count = regexCount(normalized, rule.pattern, rule.flags ?? 'i');
      checks.push({
        name: rule.label ?? `Pattern removed: ${rule.pattern}`,
        expected: 0,
        actual: count,
        passed: count === 0,
        detail: count === 0 ? undefined : 'The broken pattern is still on the live page.',
      });
    } else if (rule.type === 'pattern_present') {
      const count = regexCount(normalized, rule.pattern, rule.flags ?? 'i');
      checks.push({
        name: rule.label ?? `Pattern present: ${rule.pattern}`,
        expected: 'found',
        actual: count > 0 ? `found ${count} time(s)` : 'not found',
        passed: count > 0,
        detail: count > 0 ? undefined : 'The expected pattern was not found on the live page.',
      });
    }
  }

  let remainingPlaceholders: string[] | undefined;
  if (finding.finding_code === 'placeholder_phone') {
    const found = findPlaceholderPhones(html, text);
    remainingPlaceholders = [...new Set([...found.display, ...found.telLinks, ...found.structured])];
    checks.push({
      name: 'Placeholder phone numbers removed',
      expected: 0,
      actual: remainingPlaceholders.length,
      passed: remainingPlaceholders.length === 0,
      detail: remainingPlaceholders.length
        ? remainingPlaceholders.join(', ')
        : 'No placeholder phone numbers remain on the live page.',
    });
  }

  const failed = checks.filter((check) => !check.passed);
  const liveHash = pageBaselineHash(html);
  const pageChanged = Boolean(finding.page_hash && finding.page_hash !== liveHash);
  // No checks means no proof either way. It is inconclusive, not passed.
  const status: VerificationOutcome['status'] =
    checks.length === 0 ? 'inconclusive' : failed.length === 0 ? 'passed' : 'failed';
  return {
    status,
    checks,
    evidence: {
      ...baseEvidence,
      page_ok: true,
      page_title: /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? '',
      text_length: text.length,
      page_hash: liveHash,
      audited_page_hash: finding.page_hash || '',
      page_changed_since_audit: pageChanged,
      checks_total: checks.length,
      checks_failed: failed.length,
      failed_checks: failed.map((check) => check.name),
      ...(status === 'inconclusive'
        ? { note: 'No verification rule could be evaluated on the live page. The result is inconclusive.' }
        : {}),
      ...(remainingPlaceholders ? { remaining_placeholders: remainingPlaceholders } : {}),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Website adapters and patch instructions                             */
/* ------------------------------------------------------------------ */

/**
 * Build a readable before/after patch and owner instructions. AIRE never writes
 * to a site without an authorized connection; this artifact is the safe output.
 */
export function buildPatchArtifact(
  finding: Pick<WebsiteFinding, 'page_url' | 'finding_code' | 'title'>,
  proposal: Pick<FixProposal, 'original_content' | 'proposed_content'>,
  adapter: WebsiteAdapterId,
  directEdit = false,
): PatchArtifact {
  const beforeLines = (proposal.original_content || '(no original content recorded)').split('\n');
  const afterLines = (proposal.proposed_content || '(remove this block)').split('\n');
  const patch = [
    `--- original: ${finding.page_url}`,
    `+++ proposed: ${finding.title} (${finding.finding_code})`,
    '@@',
    ...beforeLines.map((line) => `-${line}`),
    ...afterLines.map((line) => `+${line}`),
  ].join('\n');

  const common = [
    'Back up the page or project first.',
    'This change came from an approved AIRE proposal. AIRE did not edit the live website without an authorized connection.',
    'After you apply the change, open AIRE and run "Rescan & verify" on the live page.',
  ];
  let specific: string[];
  if (adapter === 'lovable') {
    specific = [
      'Open the project in Lovable and edit the matching page.',
      'Find the original text exactly as shown in the patch and replace it with the proposed text.',
      'Check the Lovable preview. Use the Lovable publish control only when you are satisfied.',
    ];
  } else if (adapter === 'react_vite') {
    specific = [
      'Search the React / Vite project source for the exact original text.',
      'Replace it with the proposed text. Keep the surrounding markup.',
      'Run the tests and the production build, then deploy through your normal process.',
    ];
  } else if (directEdit) {
    specific = [
      'An authorized WordPress connection is selected. Use AIRE\'s apply action to send the change to a draft preview.',
      'Publishing is a separate action and needs final approval from an owner or admin.',
      'After publishing, run "Rescan & verify" in AIRE.',
    ];
  } else {
    specific = [
      'No authorized WordPress connection is selected, so AIRE prepared instructions instead.',
      'Open WordPress admin and edit the matching page.',
      'Replace the original text with the proposed text. Save a draft or preview first.',
    ];
  }

  return {
    adapter,
    summary: directEdit
      ? `${adapterById(adapter)?.label ?? adapter}: apply through the authorized connection.`
      : `${adapterById(adapter)?.label ?? adapter}: patch and instructions for the owner. No live edit was made.`,
    patch,
    instructions: [...common, ...specific],
    direct_edit: directEdit,
  };
}

/* ------------------------------------------------------------------ */
/* Hashing, freshness, approval validity and recovery                  */
/* ------------------------------------------------------------------ */

const encoder = new TextEncoder();

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Canonical text of a proposal. The database trigger builds the same string,
 * so a hash written by the browser or an Edge Function matches the hash that
 * the database checks. Keep this list and the SQL list identical.
 */
export function proposalCanonical(
  proposal: Pick<
    FixProposal,
    | 'finding_id'
    | 'version'
    | 'original_content'
    | 'proposed_content'
    | 'explanation'
    | 'reason'
    | 'expected_impact'
    | 'risk_level'
    | 'requires_user_input'
  >,
): string {
  return [
    proposal.finding_id,
    String(proposal.version),
    proposal.original_content,
    proposal.proposed_content,
    proposal.explanation,
    proposal.reason,
    proposal.expected_impact,
    proposal.risk_level,
    proposal.requires_user_input ? 'true' : 'false',
  ].join('\n');
}

/** SHA-256 hex of the canonical proposal text. */
export async function proposalHash(
  proposal: Pick<
    FixProposal,
    | 'finding_id'
    | 'version'
    | 'original_content'
    | 'proposed_content'
    | 'explanation'
    | 'reason'
    | 'expected_impact'
    | 'risk_level'
    | 'requires_user_input'
  >,
): Promise<string> {
  return sha256Hex(proposalCanonical(proposal));
}

/**
 * Stable fingerprint of the visible page text. FNV-1a 64-bit is enough to
 * detect a changed page; it is not used for approvals.
 */
export function pageBaselineHash(htmlOrText: string): string {
  const text = normalizeText(visibleText(htmlOrText));
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return `fnv1a64:${hash.toString(16).padStart(16, '0')}`;
}

/**
 * Recheck the original page before any edit or approval. If the live page
 * text no longer matches the text read at audit time, the finding is stale.
 */
export function checkPageFreshness(
  finding: Pick<WebsiteFinding, 'page_url'> & { page_hash?: string },
  live: PublicPageRead | LivePageSnapshot,
): FreshnessCheck {
  if (live.error || !live.ok || live.status < 200 || live.status >= 400 || !live.html) {
    return {
      fresh: false,
      reason: live.error || `The live page answered HTTP ${live.status || 0}. AIRE could not recheck it.`,
    };
  }
  const liveHash = pageBaselineHash(live.html);
  if (!finding.page_hash) {
    return {
      fresh: false,
      live_hash: liveHash,
      reason: 'This finding has no page fingerprint from its audit. Run a new audit before editing.',
    };
  }
  if (liveHash !== finding.page_hash) {
    return {
      fresh: false,
      live_hash: liveHash,
      reason: 'The live page changed since the audit. Run a new audit so the proposal matches the current page.',
    };
  }
  return { fresh: true, live_hash: liveHash };
}

export const APPROVAL_TTL_HOURS = 72;

export function approvalExpiry(decidedAt: Date | string): string {
  const start = decidedAt instanceof Date ? decidedAt : new Date(decidedAt);
  return new Date(start.getTime() + APPROVAL_TTL_HOURS * 3_600_000).toISOString();
}

export type ApprovalStateValue = 'none' | 'valid' | 'stale' | 'expired' | 'version_mismatch';

export interface ApprovalState {
  valid: boolean;
  state: ApprovalStateValue;
  reason: string;
}

/**
 * Decide whether an approval still covers the current proposal. Any edit,
 * a different version, or a passed expiry window makes the approval invalid.
 */
export function approvalState(
  proposal: Pick<FixProposal, 'version' | 'content_hash' | 'approved_hash' | 'approved_version' | 'approved_at'>,
  approval: Pick<FixApproval, 'proposal_hash' | 'proposal_version' | 'approval_expires_at'> | null,
  now: Date = new Date(),
): ApprovalState {
  if (!proposal.approved_hash || !proposal.approved_at || !proposal.approved_version) {
    return { valid: false, state: 'none', reason: 'The current proposal is not approved.' };
  }
  if (proposal.approved_hash !== proposal.content_hash) {
    return {
      valid: false,
      state: 'stale',
      reason: 'The proposal changed after approval. Approve the current version again.',
    };
  }
  if (proposal.approved_version !== proposal.version) {
    return {
      valid: false,
      state: 'version_mismatch',
      reason: 'The approved version does not match the current proposal version. Approve it again.',
    };
  }
  if (approval) {
    if (approval.proposal_hash !== proposal.content_hash || approval.proposal_version !== proposal.version) {
      return {
        valid: false,
        state: 'version_mismatch',
        reason: 'The approval record covers a different proposal version. Approve the current version again.',
      };
    }
    if (new Date(approval.approval_expires_at).getTime() <= now.getTime()) {
      return {
        valid: false,
        state: 'expired',
        reason: `The approval expired after ${APPROVAL_TTL_HOURS} hours. Approve the current proposal again.`,
      };
    }
  }
  return { valid: true, state: 'valid', reason: 'The approval matches the current proposal.' };
}

export interface RecoveryArtifact {
  page_url: string;
  adapter: WebsiteAdapterId;
  baseline_hash: string;
  before_content: string;
  after_content: string;
  captured_at: string;
  procedure: string[];
}

/** Stored before/after content so a change can be restored. */
export function buildRecoveryArtifact(
  finding: Pick<WebsiteFinding, 'page_url' | 'page_hash'>,
  proposal: Pick<FixProposal, 'original_content' | 'proposed_content'>,
  adapter: WebsiteAdapterId,
  beforeContent?: string,
): RecoveryArtifact {
  return {
    page_url: finding.page_url,
    adapter,
    baseline_hash: finding.page_hash || '',
    before_content: beforeContent ?? proposal.original_content,
    after_content: proposal.proposed_content,
    captured_at: new Date().toISOString(),
    procedure: [
      'Open the execution log that holds this artifact and copy the before content.',
      'Restore the before content through the same authorized connection or in the platform editor (WordPress: use the page revision history).',
      'Never restore from memory: use the stored before content exactly.',
      'Run "Rescan & verify" in AIRE after the restore. A rollback is complete only when the original issue is confirmed again.',
      'If a publication was already live, save the before content as a new revision and note the rollback in the audit log.',
    ],
  };
}

/* ------------------------------------------------------------------ */
/* WordPress text mapping                                             */
/* ------------------------------------------------------------------ */

export function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const CHANGE_PREFIX =
  /^(Shown on page|Phone link|Structured data|Office hours shown|Other mentions of 24×7 support|Broken support counter):\s*/i;

function stripChangePrefix(line: string): string {
  return line.replace(CHANGE_PREFIX, '').replace(/\s*\[appears \d+ times\]\s*$/i, '').trim();
}

export interface WordPressChangeResult {
  ok: boolean;
  html: string;
  replaced: number;
  reason: string;
}

/**
 * Map an approved proposal onto a WordPress page source. Every original line
 * must be found as exact text in the page source. When a line is missing, the
 * change is refused; AIRE does not guess where the text belongs.
 */
export function buildWordPressChange(
  rawHtml: string,
  originalContent: string,
  proposedContent: string,
): WordPressChangeResult {
  const oldLines = originalContent.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
  const newLines = proposedContent.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
  const byPrefix = new Map<string, string>();
  for (const line of newLines) {
    const match = CHANGE_PREFIX.exec(line);
    if (match) byPrefix.set(match[1].toLowerCase(), stripChangePrefix(line));
  }
  const newPlain = newLines.map(stripChangePrefix).filter(Boolean);
  const oldPlain = oldLines.map(stripChangePrefix).filter(Boolean);
  if (oldPlain.length === 0) {
    return { ok: false, html: rawHtml, replaced: 0, reason: 'The finding has no original text to locate in the WordPress page source.' };
  }

  let html = rawHtml;
  let replaced = 0;
  for (const rawLine of oldLines) {
    const prefixMatch = CHANGE_PREFIX.exec(rawLine);
    const oldText = stripChangePrefix(rawLine);
    if (oldText.length < 3) continue;
    let newText: string | undefined;
    if (prefixMatch) newText = byPrefix.get(prefixMatch[1].toLowerCase());
    if (newText === undefined && oldPlain.length === newPlain.length) {
      const index = oldPlain.indexOf(oldText);
      if (index >= 0) newText = newPlain[index];
    }
    if (newText === undefined && oldPlain.length === 1) newText = newPlain.join(' ');
    if (newText === undefined || newText === oldText) continue;
    const needle = escapeHtmlText(oldText);
    if (!html.includes(needle)) continue;
    const count = html.split(needle).length - 1;
    html = html.split(needle).join(escapeHtmlText(newText));
    replaced += count;
  }

  if (replaced === 0) {
    return {
      ok: false,
      html: rawHtml,
      replaced: 0,
      reason:
        'AIRE could not find the original text in the WordPress page source. The page may use blocks or markup AIRE cannot map. Apply the patch manually, then run Rescan & verify.',
    };
  }
  return { ok: true, html, replaced, reason: '' };
}

/* ------------------------------------------------------------------ */
/* Action gate                                                         */
/* ------------------------------------------------------------------ */

export interface FixActionGateInput {
  action: FixAction;
  role: Role | null;
  confirm: boolean;
  adapter: WebsiteAdapterId;
  connection?: AdapterConnection | null;
  /** False in local mode or when no server-side website connection exists. */
  serverWriteAvailable: boolean;
  proposal: Pick<
    FixProposal,
    'status' | 'version' | 'content_hash' | 'approved_hash' | 'approved_version' | 'approved_at'
  >;
  approval: Pick<FixApproval, 'proposal_hash' | 'proposal_version' | 'approval_expires_at'> | null;
  publication: Pick<FixPublication, 'status' | 'proposal_hash' | 'proposal_version'> | null;
  now?: Date;
}

export interface FixActionGateResult {
  allowed: boolean;
  status: number;
  reason: string;
}

const WRITE_ROLES: Role[] = ['owner', 'admin', 'operator'];
const ADMIN_ROLES: Role[] = ['owner', 'admin'];
const VERIFIABLE_STATUSES = ['approved', 'applied', 'preview_deployed', 'publish_approved', 'published', 'verified', 'failed'];

/**
 * One gate for every fix action. The local engine and the Edge Functions call
 * it, so authorization, capability, publication-state and approval-expiry rules
 * cannot drift. A blocked action never changes the website or the proposal.
 */
export function evaluateFixActionGate(input: FixActionGateInput): FixActionGateResult {
  const allow = (): FixActionGateResult => ({ allowed: true, status: 200, reason: 'Allowed.' });
  const deny = (status: number, reason: string): FixActionGateResult => ({ allowed: false, status, reason });
  const { action, role, proposal, approval, publication, adapter, connection } = input;
  const now = input.now ?? new Date();
  if (!role || !WRITE_ROLES.includes(role)) return deny(403, 'Your role cannot run website fix actions.');

  const checkApproval = (): FixActionGateResult | null => {
    const state = approvalState(proposal, approval, now);
    return state.valid ? null : deny(409, state.reason);
  };
  const capability = (target: AdapterAction): FixActionGateResult | null => {
    const decision = adapterCapabilityCheck(adapter, target, connection, input.serverWriteAvailable);
    return decision.allowed ? null : deny(403, decision.reason);
  };

  if (action === 'verify') {
    if (!VERIFIABLE_STATUSES.includes(proposal.status)) {
      return deny(409, 'Approve the proposal before verification, or apply the patch first.');
    }
    return allow();
  }

  if (action === 'apply') {
    const cap = capability('apply');
    if (cap) return cap;
    if (proposal.status !== 'approved') return deny(409, 'Approve this proposal before applying it.');
    return checkApproval() ?? allow();
  }

  if (action === 'deploy_preview') {
    const cap = capability('deploy_preview');
    if (cap) return cap;
    if (!['applied', 'preview_deployed'].includes(proposal.status)) {
      return deny(409, 'Apply the approved fix before creating a preview.');
    }
    return checkApproval() ?? allow();
  }

  if (action === 'approve_publish') {
    if (!ADMIN_ROLES.includes(role)) return deny(403, 'Only owners and admins can authorize publication.');
    if (input.confirm !== true) return deny(409, 'Final confirmation is required before publishing.');
    const cap = capability('approve_publish');
    if (cap) return cap;
    if (!publication) return deny(409, 'Create a preview before you request publication approval.');
    if (!['preview_ready', 'awaiting_final_approval'].includes(publication.status)) {
      return deny(409, 'This publication was already approved or published.');
    }
    if (proposal.status !== 'preview_deployed') {
      return deny(409, 'The preview must be ready before publication approval.');
    }
    const check = checkApproval();
    if (check) return check;
    if (publication.proposal_hash !== proposal.content_hash || publication.proposal_version !== proposal.version) {
      return deny(409, 'The proposal changed after the preview was created. Create a new preview.');
    }
    return allow();
  }

  // publish: a separate action after a recorded final approval.
  if (!ADMIN_ROLES.includes(role)) return deny(403, 'Only owners and admins can publish a fix.');
  const cap = capability('publish');
  if (cap) return cap;
  if (!publication) return deny(409, 'Final approval is required before publishing.');
  if (publication.status !== 'approved') return deny(409, 'Final approval is required before publishing.');
  if (proposal.status !== 'publish_approved') return deny(409, 'Authorize publication before you publish.');
  const check = checkApproval();
  if (check) return check;
  if (publication.proposal_hash !== proposal.content_hash || publication.proposal_version !== proposal.version) {
    return deny(409, 'The proposal changed after final approval. Approve publication again.');
  }
  return allow();
}

/* ------------------------------------------------------------------ */
/* Snapshots                                                           */
/* ------------------------------------------------------------------ */

/** Server-side snapshot of a proposal, stored with each approval record. */
export function proposalSnapshot(
  proposal: Pick<
    FixProposal,
    | 'finding_id'
    | 'version'
    | 'original_content'
    | 'proposed_content'
    | 'explanation'
    | 'reason'
    | 'expected_impact'
    | 'risk_level'
    | 'requires_user_input'
    | 'missing_info'
    | 'verification'
    | 'status'
  > & { id?: string; content_hash?: string },
): Record<string, unknown> {
  return {
    id: proposal.id ?? '',
    content_hash: proposal.content_hash ?? '',
    finding_id: proposal.finding_id,
    version: proposal.version,
    original_content: proposal.original_content,
    proposed_content: proposal.proposed_content,
    explanation: proposal.explanation,
    reason: proposal.reason,
    expected_impact: proposal.expected_impact,
    risk_level: proposal.risk_level,
    requires_user_input: proposal.requires_user_input,
    missing_info: proposal.missing_info,
    verification: proposal.verification,
    status: proposal.status,
  };
}

export type { FixApproval };
