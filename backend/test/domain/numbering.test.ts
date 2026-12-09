import { describe, it, expect } from 'vitest';
import {
  formatNumber,
  formatQuoteDisplayNo,
  isValidNumber,
  periodKey,
  SEQUENCE_KEYS,
} from '../../src/domain/numbering.js';
import { DomainError } from '../../src/domain/errors.js';

describe('numbering', () => {
  it('04 の例どおりの書式', () => {
    expect(formatNumber('C', '2026-12-09', 12)).toBe('C00012');
    expect(formatNumber('R', '2026-12-09', 1)).toBe('R2612-0001');
    expect(formatNumber('Q', '2026-12-01', 3)).toBe('Q2612-0003');
    expect(formatNumber('O', '2026-12-31', 1)).toBe('O2612-0001');
    expect(formatNumber('W', '2026-12-09', 1)).toBe('W2612-0001');
    expect(formatNumber('S', '2026-12-09', 1)).toBe('S2612-0001');
    expect(formatNumber('I', '2026-12-09', 1)).toBe('I2612-0001');
    expect(formatNumber('P', '2026-12-09', 1)).toBe('P2612-0001');
    expect(formatNumber('J', '2026-12-09', 1)).toBe('J2612-00001');
  });

  it('桁あふれは桁を増やす', () => {
    expect(formatNumber('R', '2026-12-09', 10000)).toBe('R2612-10000');
    expect(formatNumber('C', '2026-12-09', 123456)).toBe('C123456');
  });

  it('年月キー', () => {
    expect(periodKey('R', '2027-01-15')).toBe('2701');
    expect(periodKey('C', '2027-01-15')).toBe('-');
    expect(SEQUENCE_KEYS.R).toBe('CASE');
  });

  it('不正な入力はエラー', () => {
    expect(() => formatNumber('R', '2026/12/09', 1)).toThrowError(DomainError);
    expect(() => formatNumber('R', '2026-12-09', 0)).toThrowError(DomainError);
    expect(() => formatNumber('R', '2026-12-09', 1.5)).toThrowError(DomainError);
  });

  it('見積の版付き表示', () => {
    expect(formatQuoteDisplayNo('Q2612-0003', 1)).toBe('Q2612-0003');
    expect(formatQuoteDisplayNo('Q2612-0003', 2)).toBe('Q2612-0003-2');
    expect(() => formatQuoteDisplayNo('Q2612-0003', 0)).toThrowError(DomainError);
  });

  it('書式チェック', () => {
    expect(isValidNumber('R', 'R2612-0001')).toBe(true);
    expect(isValidNumber('R', 'R2612-10000')).toBe(true);
    expect(isValidNumber('R', 'R2613-0001')).toBe(false);
    expect(isValidNumber('J', 'J2612-0001')).toBe(false);
    expect(isValidNumber('C', 'C00012')).toBe(true);
    expect(isValidNumber('C', 'C0012')).toBe(false);
  });
});
