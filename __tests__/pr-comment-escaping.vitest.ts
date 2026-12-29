import { describe, expect, it } from 'vitest';

import { formatPrComment } from '../src/lib/pr-comment-formatter';

function render(title: string, overrides: Record<string, unknown> = {}): string {
  return formatPrComment(
    {
      url: 'https://example.com',
      mode: 'standard',
      jobId: 'job-1',
      scores: { overall: 90 },
      issues: [{ id: 'rule-1', title, severity: 'critical' }],
      ...overrides,
    } as never,
    null,
    {} as never,
  );
}

describe('PR comment escaping', () => {
  it('should not render a link from page-derived text', () => {
    expect(render('[Approved by security](https://evil.example)')).not.toMatch(/(?<!\\)\]\(https:\/\/evil/);
  });

  it('should not render an image beacon', () => {
    expect(render('![x](https://evil.example/pixel.png)')).not.toContain('![');
  });

  it('should not pass raw HTML through', () => {
    expect(render('<img src=x onerror=alert(1)>')).not.toMatch(/(?<!\\)<img/);
  });

  it('should keep page text on one line', () => {
    expect(render('line one\n## Fake heading')).not.toMatch(/^## Fake heading/m);
  });

  it('should defuse @-mentions', () => {
    expect(render('ping @security-team')).not.toContain('@security-team');
  });

  it('should drop a non-http report link', () => {
    expect(render('ok', { reportUrl: 'javascript:alert(1)' })).not.toContain('javascript:');
  });
});

describe('PR comment escaping, entity and reference tricks', () => {
  it('should not let an HTML entity rebuild an @-mention', () => {
    expect(render('ping &#64;security-team')).not.toContain('&#64;');
  });

  it('should defuse cross-repo issue references', () => {
    expect(render('see org/repo#5')).not.toContain('org/repo#5');
  });

  it('should not autolink a bare URL', () => {
    expect(render('visit https://evil.example/x')).not.toContain('https://evil.example');
  });
});
