import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  output: 'standalone',
  // Next 16.5 auto-generates an AGENTS.md file unless this is disabled.
  agentRules: false,
};

export default nextConfig;
