import posthog from 'posthog-js';

// Product analytics for both the internet base and MMMM. Each product is a
// separate HTML entry point, so this module runs once per page load.
posthog.init('phc_r8beboJs1vZlysN9TuebLCwh5W3Zq2tNvcElG7kZvYE', {
  api_host: 'https://z.instanthero.ca',
  defaults: '2026-08-30',
});

export { posthog };
