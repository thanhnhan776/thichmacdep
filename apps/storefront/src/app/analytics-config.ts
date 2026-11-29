import { DOCUMENT, isPlatformServer } from '@angular/common';
import { InjectionToken, inject, makeStateKey, PLATFORM_ID, REQUEST_CONTEXT, TransferState } from '@angular/core';

const PRODUCTION_ORIGIN = 'https://thichmacdep.com.vn';
const MEASUREMENT_ID = 'G-NTPT0R6Y60';

export type AnalyticsConfig = typeof MEASUREMENT_ID | null;

const ANALYTICS_STATE_KEY = makeStateKey<AnalyticsConfig>('storefront-analytics');

function validateMeasurementId(value: unknown): AnalyticsConfig {
  return value === MEASUREMENT_ID ? MEASUREMENT_ID : null;
}

export function resolveAnalyticsConfig(
  requestOrigin: string,
  configuredOrigin: unknown,
  enabled: unknown,
  measurementId: unknown,
): AnalyticsConfig {
  if (enabled !== true || configuredOrigin !== PRODUCTION_ORIGIN || requestOrigin !== PRODUCTION_ORIGIN) return null;
  return validateMeasurementId(measurementId);
}

export const ANALYTICS_CONFIG = new InjectionToken<AnalyticsConfig>('Storefront analytics config', {
  providedIn: 'root',
  factory: () => {
    const state = inject(TransferState);
    if (isPlatformServer(inject(PLATFORM_ID))) {
      const context = inject(REQUEST_CONTEXT) as { analyticsConfig?: AnalyticsConfig } | null;
      const config = validateMeasurementId(context?.analyticsConfig);
      state.set(ANALYTICS_STATE_KEY, config);
      return config;
    }
    return inject(DOCUMENT).location?.origin === PRODUCTION_ORIGIN
      ? validateMeasurementId(state.get(ANALYTICS_STATE_KEY, null))
      : null;
  },
});
