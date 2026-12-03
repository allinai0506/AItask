import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      // Pre-transform core workspace views on dev startup so clicking tabs never waits on cold compiles
      warmup: {
        clientFiles: [
          './src/App.tsx',
          './src/components/layout/AppShell.tsx',
          './src/components/modules/DashboardView.tsx',
          './src/components/modules/ExecutiveWorkspaceView.tsx',
          './src/components/modules/PersonalApprovalAgentView.tsx',
          './src/components/modules/PersonalApprovalAgentPanel.tsx',
          './src/components/modules/InboxView.tsx',
          './src/components/modules/WorkItemsView.tsx',
          './src/components/modules/ProjectsView.tsx',
          './src/components/modules/GoalAgentView.tsx',
          './src/components/modules/SystemAdminConsoleView.tsx',
        ],
      },
    },
  };
});
