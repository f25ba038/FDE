import type { FastifyError, FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { DomainError } from '../domain/errors.js';

/** 05_API設計.md §1.3 のエラーコード */
export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'SCHEDULE_CONFLICT'
  | 'INVALID_STATE'
  | 'BUSINESS_RULE'
  | 'INTERNAL_ERROR';

export interface ErrorDetail {
  field?: string;
  message: string;
  [key: string]: unknown;
}

const STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  SCHEDULE_CONFLICT: 409,
  INVALID_STATE: 422,
  BUSINESS_RULE: 422,
  INTERNAL_ERROR: 500,
};

const DEFAULT_MESSAGE: Record<ErrorCode, string> = {
  VALIDATION_ERROR: '入力内容に誤りがあります。',
  UNAUTHENTICATED: 'ログインしてください。',
  FORBIDDEN: '権限がありません。',
  NOT_FOUND: '対象が見つかりません。',
  CONFLICT: '他の人が更新しました。再読み込みしてください。',
  SCHEDULE_CONFLICT: '工程予約の時間が重なっています。',
  INVALID_STATE: 'この状態では操作できません。',
  BUSINESS_RULE: '業務ルールに違反しています。',
  INTERNAL_ERROR: '時間をおいて再度お試しください。',
};

/** ハンドラー・サービスから投げる業務エラー */
export class AppError extends Error {
  readonly statusCode: number;
  constructor(
    readonly code: ErrorCode,
    message?: string,
    readonly details: ErrorDetail[] = [],
  ) {
    super(message ?? DEFAULT_MESSAGE[code]);
    this.statusCode = STATUS[code];
  }
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error: FastifyError | Error, request, reply) => {
    if (error instanceof AppError) {
      return reply
        .status(error.statusCode)
        .send({ code: error.code, message: error.message, details: error.details });
    }
    if (error instanceof DomainError) {
      // domain/ の業務ルール違反 → 422。工程予約の重なりだけ 409 SCHEDULE_CONFLICT
      const code: ErrorCode = error.code === 'SCHEDULE_CONFLICT' ? 'SCHEDULE_CONFLICT'
        : /TRANSITION|STATE/.test(error.code) ? 'INVALID_STATE' : 'BUSINESS_RULE';
      return reply.status(STATUS[code]).send({
        code,
        message: error.message,
        details: [{ message: error.message, reason: error.code }],
      });
    }
    if (error instanceof ZodError) {
      return reply.status(400).send({
        code: 'VALIDATION_ERROR',
        message: DEFAULT_MESSAGE.VALIDATION_ERROR,
        details: error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }
    const fe = error as FastifyError;
    if (fe.validation) {
      return reply.status(400).send({
        code: 'VALIDATION_ERROR',
        message: DEFAULT_MESSAGE.VALIDATION_ERROR,
        details: fe.validation.map((v) => ({
          field: v.instancePath.replace(/^\//, '').replace(/\//g, '.') ||
            String((v.params as { missingProperty?: string }).missingProperty ?? ''),
          message: v.message ?? '',
        })),
      });
    }
    if (fe.statusCode && fe.statusCode >= 400 && fe.statusCode < 500) {
      const code: ErrorCode = fe.statusCode === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR';
      return reply
        .status(fe.statusCode)
        .send({ code, message: DEFAULT_MESSAGE[code], details: [] });
    }
    request.log.error(error);
    return reply
      .status(500)
      .send({ code: 'INTERNAL_ERROR', message: DEFAULT_MESSAGE.INTERNAL_ERROR, details: [] });
  });

  app.setNotFoundHandler((_request, reply) => {
    reply.status(404).send({ code: 'NOT_FOUND', message: DEFAULT_MESSAGE.NOT_FOUND, details: [] });
  });
}
