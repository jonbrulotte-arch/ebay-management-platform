import type { NextConfig } from 'next';

const config: NextConfig = {
  transpilePackages: ['@emp/config', '@emp/core', '@emp/db', '@emp/ebay', '@emp/salsify'],
  serverExternalPackages: ['postgres'],
};

export default config;
