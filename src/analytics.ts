import posthog from 'posthog-js';

// Product analytics for both the internet base and MMMM. Each product is a
// separate HTML entry point, so this module runs once per page load.
posthog.init('phc_r8beboJs1vZlysN9TuebLCwh5W3Zq2tNvcElG7kZvYE', {
  api_host: 'https://z.instanthero.ca',
  defaults: '2026-08-30',
});

// TikTok Pixel. Keep the queue and loader behavior from TikTok's base code so
// events queued before the SDK loads are replayed by it.
const TIKTOK_PIXEL_ID = 'DCGPC93C77U3TBBAL2O0';
const TIKTOK_SDK_URL = 'https://analytics.tiktok.com/i18n/pixel/events.js';
const TIKTOK_METHODS = [
  'page',
  'track',
  'identify',
  'instances',
  'debug',
  'on',
  'off',
  'once',
  'ready',
  'alias',
  'group',
  'enableCookie',
  'disableCookie',
  'holdConsent',
  'revokeConsent',
  'grantConsent',
];

type TiktokPixelCommand = [method: string, ...args: unknown[]];

interface TiktokPixelLoadOptions {
  partner?: string;
}

interface TiktokPixelInstance extends Array<TiktokPixelCommand> {
  _u?: string;
  [key: string]: unknown;
}

interface TiktokPixelQueue extends TiktokPixelInstance {
  methods: string[];
  setAndDefer: (queue: TiktokPixelInstance, method: string) => void;
  instance: (id: string) => TiktokPixelInstance;
  load: (id: string, options?: TiktokPixelLoadOptions) => void;
  page: () => void;
  _i?: Record<string, TiktokPixelInstance>;
  _t?: Record<string, number>;
  _o?: Record<string, TiktokPixelLoadOptions>;
}

declare global {
  interface Window {
    TiktokAnalyticsObject?: string;
    ttq?: TiktokPixelQueue;
  }
}

const ttq = (window.ttq ?? []) as TiktokPixelQueue;
window.TiktokAnalyticsObject = 'ttq';
window.ttq = ttq;

ttq.methods = TIKTOK_METHODS;
ttq.setAndDefer = (queue, method) => {
  queue[method] = (...args: unknown[]) => {
    queue.push([method, ...args]);
  };
};
for (const method of ttq.methods) ttq.setAndDefer(ttq, method);
const newInstance = (): TiktokPixelInstance => [] as unknown as TiktokPixelInstance;
ttq.instance = (id) => {
  const instance = ttq._i?.[id] ?? newInstance();
  for (const method of ttq.methods) ttq.setAndDefer(instance, method);
  return instance;
};
ttq.load = (id, options) => {
  const instance = newInstance();
  (ttq._i ??= {})[id] = instance;
  instance._u = TIKTOK_SDK_URL;
  (ttq._t ??= {})[id] = Date.now();
  (ttq._o ??= {})[id] = options ?? {};
  const script = document.createElement('script');
  script.type = 'text/javascript';
  script.async = true;
  script.src = `${TIKTOK_SDK_URL}?sdkid=${id}&lib=ttq`;
  const firstScript = document.getElementsByTagName('script')[0];
  if (firstScript?.parentNode) firstScript.parentNode.insertBefore(script, firstScript);
  else document.head.appendChild(script);
};

ttq.load(TIKTOK_PIXEL_ID);
ttq.page();

export { posthog, ttq };
