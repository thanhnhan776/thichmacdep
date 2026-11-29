import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AnalyticsConsent } from './analytics-consent';
import { LanguageService } from './language';
import { type AnalyticsChoice, StorefrontAnalytics } from './storefront-analytics';

function setup(initial: AnalyticsChoice | null = null) {
  const available = signal(true);
  const choice = signal(initial);
  const requiresReload = signal(false);
  const analytics = {
    available, choice, requiresReload,
    choose: vi.fn((next: AnalyticsChoice) => choice.set(next)),
    reloadToEnable: vi.fn(),
  };
  TestBed.configureTestingModule({
    imports: [AnalyticsConsent],
    providers: [{ provide: StorefrontAnalytics, useValue: analytics }],
  });
  const fixture = TestBed.createComponent(AnalyticsConsent);
  const language = TestBed.inject(LanguageService);
  const host = fixture.nativeElement as HTMLElement;
  function render() { fixture.detectChanges(); }
  function button(label: string): HTMLButtonElement {
    const target = Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
      .find(candidate => candidate.textContent.trim() === label);
    if (!target) throw new Error(`No button with name "${label}"`);
    return target;
  }
  function click(label: string) { button(label).click(); render(); }
  return { analytics, available, language, requiresReload, host, button, click, render };
}

describe('analytics consent controls', () => {
  beforeEach(() => localStorage.removeItem('storefront-language'));
  afterEach(() => localStorage.removeItem('storefront-language'));

  it('renders no consent region when analytics is unavailable', () => {
    const test = setup();
    test.available.set(false);
    test.render();
    expect(test.host.querySelector('aside')).toBeNull();
  });

  it('offers both choices in Vietnamese and carries focus back to settings after decline', () => {
    const test = setup();
    test.render();
    const settings = test.button('Cài đặt phân tích');
    expect(settings.getAttribute('aria-expanded')).toBe('true');
    expect(test.button('Cho phép phân tích')).toBeTruthy();
    test.click('Từ chối phân tích');
    expect(test.analytics.choose).toHaveBeenCalledWith('declined');
    expect(settings.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(settings);
  });

  it('offers both choices in English and makes withdrawal discoverable after opting in', () => {
    const test = setup();
    test.render();
    test.language.set('en');
    test.render();
    expect(test.button('Decline analytics')).toBeTruthy();
    test.click('Allow analytics');
    expect(test.analytics.choose).toHaveBeenCalledWith('accepted');
    test.click('Analytics settings');
    test.click('Withdraw consent');
    expect(test.analytics.choose).toHaveBeenLastCalledWith('declined');
  });

  it('offers explicit reload if an accepted choice cannot enable an already withdrawn tag', () => {
    const test = setup('accepted');
    test.requiresReload.set(true);
    test.render();
    test.language.set('en');
    test.render();
    test.click('Reload to enable analytics');
    expect(test.analytics.reloadToEnable).toHaveBeenCalledOnce();
  });
});
