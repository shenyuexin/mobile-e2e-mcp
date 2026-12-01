import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildDefaultConfig } from '../src/config.js';
import { parseExploreFlags } from '../src/cli.js';
import { createRedactionSummary, redactJsonValue, redactText } from '../src/report/redaction.js';
import { generateReport } from '../src/report/index.js';
import type { FailureEntry, PageEntry } from '../src/types.js';

test('parseExploreFlags accepts --redact and repeatable --redact-pattern and rejects invalid regex', () => {
  const ok = parseExploreFlags(['--redact', '--redact-pattern', 'secret_[0-9]+', '--redact-pattern', 'TOK-[A-Z]+']);
  assert.equal(ok.error, undefined);
  assert.equal(ok.redact, true);
  assert.deepEqual(ok.redactPatterns, ['secret_[0-9]+', 'TOK-[A-Z]+']);

  const bad = parseExploreFlags(['--redact-pattern', '[unclosed']);
  assert.match(bad.error ?? '', /Invalid --redact-pattern/);
});

test('redactText and redactJsonValue mask PII, tokens, UDIDs, local paths, and custom patterns without breaking IDs', () => {
  const counts: Record<string, number> = {};
  const config = {
    enabled: true,
    patterns: ['TICKET-[0-9]{4}'],
  };
  const sample =
    'User alice@example.com on /Users/alice/Desktop/note.txt using Bearer abcdef1234567890 for 12345678-1234-1234-1234-1234567890AB at 192.168.1.42 phone 415-555-0199 tag TICKET-9042';
  const redacted = redactText(sample, config, counts);

  assert.equal(redacted.includes('alice@example.com'), false);
  assert.equal(redacted.includes('/Users/alice/'), false);
  assert.equal(redacted.includes('abcdef1234567890'), false);
  assert.equal(redacted.includes('12345678-1234-1234-1234-1234567890AB'), false);
  assert.equal(redacted.includes('192.168.1.42'), false);
  assert.equal(redacted.includes('415-555-0199'), false);
  assert.equal(redacted.includes('TICKET-9042'), false);
  assert.match(redacted, /\[REDACTED:EMAIL\]/);
  assert.match(redacted, /\/Users\/\[REDACTED:USER\]/);
  assert.match(redacted, /Bearer \[REDACTED:TOKEN\]/);
  assert.match(redacted, /\[REDACTED:UDID\]/);
  assert.match(redacted, /\[REDACTED:IP\]/);
  assert.match(redacted, /\[REDACTED:PHONE\]/);
  assert.match(redacted, /\[REDACTED:CUSTOM\]/);

  const summary = createRedactionSummary(true, counts);
  assert.equal(summary.enabled, true);
  assert.ok(summary.totalRedactions >= 7);

  const jsonObj = redactJsonValue(
    {
      screenId: '12345678-1234-1234-1234-1234567890AB',
      screenTitle: 'alice@example.com Notes',
      deviceId: '12345678-1234-1234-1234-1234567890AB',
    },
    config,
  );
  assert.equal(jsonObj.screenId, '12345678-1234-1234-1234-1234567890AB');
  assert.equal(jsonObj.screenTitle, '[REDACTED:EMAIL] Notes');
  assert.equal(jsonObj.deviceId, '[REDACTED:UDID]');
});

test('generateReport applies opt-in redaction across generated files and preserves raw output when disabled', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'm2e-explorer-redact-'));
  try {
    const pages: PageEntry[] = [
      {
        id: 'p1',
        screenId: 'scr-1',
        screenTitle: 'Inbox for bob@company.io',
        depth: 0,
        path: ['bob@company.io'],
        arrivedFrom: null,
        viaElement: null,
        loadTimeMs: 40,
        clickableCount: 2,
        hasFailure: true,
        failedElements: [
          {
            elementLabel: 'Call 415-555-1234',
            failureType: 'tap-failed',
            retryCount: 1,
            errorMessage: 'Token Bearer secret_token_value_123 rejected at /Users/alice/dev/app',
          },
        ],
        visibleTexts: ['bob@company.io', '/Users/alice/Notes'],
      },
    ];
    const failures: FailureEntry[] = [
      {
        pageScreenId: 'scr-1',
        elementLabel: 'Call 415-555-1234',
        failureType: 'tap-failed',
        retryCount: 1,
        errorMessage: 'Token Bearer secret_token_value_123 rejected at /Users/alice/dev/app',
        depth: 0,
        path: ['bob@company.io'],
      },
    ];

    const config = buildDefaultConfig({
      appId: 'com.example.notes',
      reportDir: dir,
      deviceId: '12345678-1234-1234-1234-1234567890AB',
      redaction: { enabled: true },
    });

    const paths = await generateReport(pages, failures, config, {
      partial: false,
      durationMs: 120,
      runId: 'redacted-run',
    });

    const files = [
      paths.summaryJsonPath,
      paths.reportMdPath,
      paths.reportHtmlPath,
      paths.failureReviewJsonPath,
      paths.failureReviewMdPath,
      paths.treeTxtPath,
      paths.configJsonPath,
    ];
    for (const file of files) {
      const text = readFileSync(file, 'utf-8');
      assert.equal(text.includes('bob@company.io'), false, `leaked email in ${file}`);
      assert.equal(text.includes('secret_token_value_123'), false, `leaked token in ${file}`);
      assert.equal(text.includes('/Users/alice'), false, `leaked path in ${file}`);
      assert.equal(text.includes('415-555-1234'), false, `leaked phone in ${file}`);
      assert.equal(text.includes('12345678-1234-1234-1234-1234567890AB'), false, `leaked UDID in ${file}`);
    }

    const summary = JSON.parse(readFileSync(paths.summaryJsonPath, 'utf-8')) as {
      redaction?: { enabled: boolean; totalRedactions: number };
    };
    assert.equal(summary.redaction?.enabled, true);
    assert.ok((summary.redaction?.totalRedactions ?? 0) > 0);
    // Input arrays must remain unmutated
    assert.equal(pages[0]!.screenTitle, 'Inbox for bob@company.io');

    const unredactedConfig = buildDefaultConfig({
      appId: 'com.example.notes',
      reportDir: dir,
      deviceId: '12345678-1234-1234-1234-1234567890AB',
    });
    const rawPaths = await generateReport(pages, failures, unredactedConfig, {
      partial: false,
      durationMs: 120,
      runId: 'raw-run',
    });
    const rawSummary = readFileSync(rawPaths.summaryJsonPath, 'utf-8');
    assert.equal(rawSummary.includes('bob@company.io'), true);
    assert.equal(JSON.parse(rawSummary).redaction, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
