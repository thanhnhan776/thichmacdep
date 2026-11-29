import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LanguageService } from './language';
import { type AnalyticsChoice, StorefrontAnalytics } from './storefront-analytics';

@Component({
  selector: 'app-analytics-consent',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './analytics-consent.html',
  styleUrl: './analytics-consent.css',
})
export class AnalyticsConsent {
  readonly analytics = inject(StorefrontAnalytics);
  readonly text = inject(LanguageService).analyticsText;
  private readonly openOverride = signal<boolean | null>(null);
  readonly open = computed(() => this.openOverride() ?? (this.analytics.choice() === null || this.analytics.requiresReload()));

  toggle(): void {
    this.openOverride.set(!this.open());
  }

  choose(choice: AnalyticsChoice, toggle: HTMLButtonElement): void {
    this.analytics.choose(choice);
    if (this.analytics.choice() === choice) {
      this.openOverride.set(false);
      toggle.focus();
    }
  }
}
