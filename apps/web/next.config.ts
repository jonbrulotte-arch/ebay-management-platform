import type { NextConfig } from 'next';

const config: NextConfig = {
  transpilePackages: [
    '@emp/auth',
    '@emp/backup',
    '@emp/config',
    '@emp/core',
    '@emp/db',
    '@emp/ebay',
    '@emp/inventory',
    '@emp/mail',
    '@emp/offers',
    '@emp/ops',
    '@emp/insights',
    '@emp/updates',
    '@emp/onboarding',
    '@emp/payouts',
    '@emp/salsify',
  ],
  serverExternalPackages: ['postgres', 'mysql2', 'exceljs'],
};

export default config;
