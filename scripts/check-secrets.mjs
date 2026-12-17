import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

const ALLOWED_CHAT_IDS = new Set([
  '-1001234567890',
  '-1001111111111',
  '-1002222222222',
  '-100999888777',
]);

const SYNTHETIC_AREA_CODES = new Set(['555', '111', '000', '123']);

const PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const TELEGRAM_BOT_TOKEN_RE = /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g;
const NEGATIVE_CHAT_ID_RE = /(?<![0-9A-Za-z])-(?:100\d{7,12}|\d{9,12})(?![0-9A-Za-z])/g;
const FORMATTED_US_PHONE_RE =
  /(?<!\d)(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4})(?!\d)/g;
const KEYWORD_RAW_PHONE_RE = /(?:zelle|phone|tel)[^\n]{0,30}\b(\d{10})\b/gi;

function isSyntheticPhoneDigits(tenDigits) {
  return SYNTHETIC_AREA_CODES.has(tenDigits.slice(0, 3));
}

function redactDigits(value) {
  if (value.length <= 4) return '****';
  return `${value.slice(0, 2)}***${value.slice(-2)}`;
}

/**
 * Checks whether a tracked/staged file path is forbidden from being committed.
 */
export function isForbiddenPath(filePath) {
  const base = basename(filePath);
  if (base === '.env' || (base.startsWith('.env.') && base !== '.env.example')) {
    return 'Environment file must not be committed';
  }
  if (base.endsWith('.log')) {
    return 'Log file must not be committed';
  }
  return null;
}

/**
 * Scans text content of a file for structural secrets or real PII patterns.
 */
export function scanContent(filePath, content) {
  if (filePath === 'package-lock.json' || content.includes('\0')) {
    return [];
  }

  const findings = [];
  const lines = content.split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const lineNumber = idx + 1;

    if (PRIVATE_KEY_RE.test(line)) {
      findings.push({
        filePath,
        line: lineNumber,
        rule: 'private-key',
        message: 'Private key block detected',
      });
    }

    for (const match of line.matchAll(TELEGRAM_BOT_TOKEN_RE)) {
      findings.push({
        filePath,
        line: lineNumber,
        rule: 'telegram-bot-token',
        message: `Possible Telegram Bot API token (${redactDigits(match[0])})`,
      });
    }

    for (const match of line.matchAll(NEGATIVE_CHAT_ID_RE)) {
      const candidate = match[0];
      if (!ALLOWED_CHAT_IDS.has(candidate)) {
        findings.push({
          filePath,
          line: lineNumber,
          rule: 'telegram-chat-id',
          message: `Non-synthetic negative Telegram chat ID (${redactDigits(candidate)})`,
        });
      }
    }

    for (const match of line.matchAll(FORMATTED_US_PHONE_RE)) {
      const digits = match[0].replace(/\D/g, '');
      const tenDigits = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
      if (tenDigits.length === 10 && !isSyntheticPhoneDigits(tenDigits)) {
        findings.push({
          filePath,
          line: lineNumber,
          rule: 'phone-number',
          message: `Non-synthetic 10-digit phone number (${redactDigits(tenDigits)})`,
        });
      }
    }

    for (const match of line.matchAll(KEYWORD_RAW_PHONE_RE)) {
      const tenDigits = match[1];
      if (!isSyntheticPhoneDigits(tenDigits)) {
        findings.push({
          filePath,
          line: lineNumber,
          rule: 'phone-number',
          message: `Non-synthetic 10-digit number near payment/phone keyword (${redactDigits(tenDigits)})`,
        });
      }
    }
  }

  return findings;
}

function getTargetFiles(stagedOnly) {
  const args = stagedOnly
    ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']
    : ['ls-files', '-z'];
  const raw = execFileSync('git', args, { encoding: 'utf8' });
  return raw.split('\0').filter(Boolean);
}

function readTargetFile(filePath, stagedOnly) {
  if (stagedOnly) {
    return execFileSync('git', ['show', `:${filePath}`], { encoding: 'utf8' });
  }
  return readFileSync(filePath, 'utf8');
}

function main() {
  const stagedOnly = process.argv.includes('--staged');
  const files = getTargetFiles(stagedOnly);
  const allFindings = [];

  for (const filePath of files) {
    const pathReason = isForbiddenPath(filePath);
    if (pathReason) {
      allFindings.push({
        filePath,
        line: 1,
        rule: 'forbidden-file',
        message: pathReason,
      });
      continue;
    }

    const content = readTargetFile(filePath, stagedOnly);
    allFindings.push(...scanContent(filePath, content));
  }

  if (allFindings.length > 0) {
    for (const finding of allFindings) {
      console.error(
        `${finding.filePath}:${finding.line}: [${finding.rule}] ${finding.message}`,
      );
    }
    process.exitCode = 1;
    return;
  }

  console.log(`check:secrets passed (${files.length} files scanned)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
