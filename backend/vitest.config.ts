import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // DB を使うテストが同じ SQLite ファイルを奪い合わないよう、ファイル単位で直列実行
    fileParallelism: false,
  },
});
