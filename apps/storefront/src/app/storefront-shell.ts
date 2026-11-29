import { ChangeDetectionStrategy, Component, computed, inject, input, RESPONSE_INIT, signal } from '@angular/core';
import { ResolveFn, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { CatalogApi, type Category, type StoreSettings } from './catalog-api';
import { LanguageService } from './language';

export type ShellData = { categories: Category[]; settings: StoreSettings | null; error: false } | { error: true };

const FOOTER_COPY = {
  vi: {
    intro: 'Khám phá các thiết kế của Thích Mặc Đẹp. Nhắn tin cho tụi mình nếu bạn cần tư vấn kích cỡ hoặc muốn hỏi sản phẩm còn hàng không.',
    connect: 'Kết nối với chúng mình',
    message: 'Nhắn tin qua Messenger',
  },
  en: {
    intro: 'Explore designs by Thích Mặc Đẹp. Message us for sizing advice or to check what’s in stock.',
    connect: 'Find us online',
    message: 'Message us on Messenger',
  },
} as const;

const FOOTER_PROFILES = [
  { key: 'facebook', label: 'Facebook', url: 'https://www.facebook.com/thichmacdep3007/' },
  { key: 'instagram', label: 'Instagram', url: 'https://www.instagram.com/thich_mac_dep_vn/' },
  { key: 'tiktok', label: 'TikTok', url: 'https://www.tiktok.com/@thich_mac_dep_vn' },
] as const;

export const resolveStorefrontShell: ResolveFn<ShellData> = async () => {
  const api = inject(CatalogApi);
  const response = inject(RESPONSE_INIT, { optional: true });
  try {
    const [categories, settings] = await Promise.all([api.categories(), api.storeSettings()]);
    return { categories, settings, error: false };
  } catch {
    if (response) response.status = 500;
    return { error: true };
  }
};

@Component({
  selector: 'app-storefront-shell',
  imports: [RouterLink, RouterLinkActive, RouterOutlet],
  templateUrl: './storefront-shell.html',
  styleUrl: './storefront-shell.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StorefrontShell {
  readonly language = inject(LanguageService);
  readonly shellData = input<ShellData>();
  readonly categoriesInput = input<readonly Category[]>([], { alias: 'categories' });
  readonly settingsInput = input<StoreSettings | null>(null, { alias: 'settings' });
  readonly categories = computed(() => { const data = this.shellData(); return data && !data.error ? data.categories : this.categoriesInput() ?? []; });
  readonly settings = computed(() => { const data = this.shellData(); return data && !data.error ? data.settings : this.settingsInput() ?? null; });
  readonly menuOpen = signal(false);
  readonly categoriesOpen = signal(false);
  readonly footerCopy = computed(() => FOOTER_COPY[this.language.current()]);
  readonly copyrightYear = new Date().getUTCFullYear();

  readonly contacts = computed(() => {
    const settings = this.settings();
    if (!settings) return [];
    const entries = [
      ['tiktok', this.language.text().tikTok, settings.tiktokUrl],
      ['instagram', this.language.text().instagram, settings.instagramUrl],
      ['zalo', this.language.text().zalo, settings.zaloUrl],
      ['messenger', this.language.text().messenger, settings.messengerUrl],
      ['other', this.language.text().otherContact, settings.otherContactUrl],
    ] as const;
    return entries.flatMap(([key, label, value]) => {
      if (!value || value !== value.trim()) return [];
      try {
        const url = new URL(value);
        return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname && !url.username && !url.password
          ? [{ key, label, url: url.href }] : [];
      } catch {
        return [];
      }
    });
  });

  readonly footerProfiles = computed(() => [
    ...FOOTER_PROFILES.map(profile => this.contacts().find(contact => contact.key === profile.key) ?? profile),
    ...this.contacts().filter(({ key }) => key === 'zalo' || key === 'other'),
  ]);
  readonly footerMessengerUrl = computed(() =>
    this.contacts().find(({ key }) => key === 'messenger')?.url ?? 'https://m.me/thichmacdep3007');

  closeMenus(): void {
    this.menuOpen.set(false);
    this.categoriesOpen.set(false);
  }
}
