import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nextNumber } from '../../src/services/numberingService.js';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
beforeAll(async () => {
  t = await createTestApp();
}, 60_000);
afterAll(() => t.close());

describe('nextNumber', () => {
  it('同じ月は連番が進み、顧客コードは月でリセットしない', async () => {
    const at = new Date('2026-12-09T03:00:00Z');
    expect(await nextNumber(t.prisma, 'R', at)).toBe('R2612-0001');
    expect(await nextNumber(t.prisma, 'R', at)).toBe('R2612-0002');
    expect(await nextNumber(t.prisma, 'R', new Date('2027-01-05T03:00:00Z'))).toBe('R2701-0001');
    const c1 = await nextNumber(t.prisma, 'C', at);
    expect(c1).toMatch(/^C\d{5}$/);
  });

  it('日本時間で日付を判定する（UTC 12/31 15:00 は JST 1/1）', async () => {
    expect(await nextNumber(t.prisma, 'Q', new Date('2026-12-31T15:00:00Z'))).toBe('Q2701-0001');
  });
});
