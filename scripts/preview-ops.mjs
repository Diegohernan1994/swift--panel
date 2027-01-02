import { launchOpsServer } from '../tests/site.mjs';

const port = Number(process.env.PORT || 4388);
const site = await launchOpsServer({
  output: 'dist',
  port,
  persistPath: '.local-data',
  envOverrides: {
    REQUIRE_LOGIN: process.env.REQUIRE_LOGIN || '0',
    OPENAI_API_KEY: process.env.OPENAI_API_KEY || '',
    DISABLE_OUTBOUND_EMAIL: '1',
    DISABLE_OUTBOUND_TRANSLATE: process.env.OPENAI_API_KEY ? '0' : '1',
  },
});

console.log('====================================================');
console.log(' Swift Command Desk (Local D1 + R2 + PWA Preview)');
console.log(' URL: ' + site.origin + '/');
console.log(' Storage: .local-data/ (persisted across restarts)');
console.log(' Profiles: Seda (Admin/EN) | Gabriel | Giuliano | Diego (ES)');
console.log(' Default Demo Password: SwiftOps2026!');
console.log('====================================================');

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.once(sig, async () => {
    await site.stop();
    process.exit(0);
  });
}
