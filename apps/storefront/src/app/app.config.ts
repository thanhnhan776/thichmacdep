import { ApplicationConfig, inject, provideAppInitializer, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, TitleStrategy, withComponentInputBinding } from '@angular/router';
import { routes } from './app.routes';
import { provideClientHydration } from '@angular/platform-browser';
import { provideHttpClient } from '@angular/common/http';
import { SeoTitleStrategy } from './seo';
import { ANALYTICS_CONFIG } from './analytics-config';
import { StorefrontAnalytics } from './storefront-analytics';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideAppInitializer(() => {
      // Serialize the deployment config and register the browser-only startup before initial navigation.
      inject(ANALYTICS_CONFIG);
      inject(StorefrontAnalytics);
    }),
    { provide: TitleStrategy, useClass: SeoTitleStrategy },
    provideRouter(routes, withComponentInputBinding()), provideClientHydration(), provideHttpClient()
  ]
};
