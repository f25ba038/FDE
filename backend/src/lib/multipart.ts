/**
 * @fastify/multipart で受けた multipart/form-data から、ファイル1つとテキスト項目を取り出す共通処理。
 */
import type { FastifyRequest } from 'fastify';
import { AppError } from '../plugins/errorHandler.js';

export interface MultipartFile {
  fieldName: string;
  fileName: string;
  contentType: string | null;
  content: Buffer;
}

export interface MultipartResult {
  file: MultipartFile | null;
  fields: Record<string, string>;
}

/**
 * 本文を最後まで読み、fileField のファイル（最初の1つ）とテキスト項目を返す。
 * maxBytes を超えたら 400（VALIDATION_ERROR）。
 */
export async function readMultipart(
  request: FastifyRequest,
  opts: { fileField?: string; maxBytes: number },
): Promise<MultipartResult> {
  const fileField = opts.fileField ?? 'file';
  const fields: Record<string, string> = {};
  let file: MultipartFile | null = null;
  try {
    for await (const part of request.parts({ limits: { fileSize: opts.maxBytes } })) {
      if (part.type === 'file') {
        const content = await part.toBuffer(); // 読み捨てないと次のパートに進めない
        if (part.fieldname === fileField && file == null && part.filename) {
          file = { fieldName: part.fieldname, fileName: part.filename, contentType: part.mimetype || null, content };
        }
      } else {
        fields[part.fieldname] = String(part.value ?? '');
      }
    }
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'FST_REQ_FILE_TOO_LARGE') {
      const mb = Math.floor(opts.maxBytes / 1024 / 1024);
      throw new AppError('VALIDATION_ERROR', undefined, [{ field: fileField, message: `ファイルは ${mb}MB 以下にしてください。` }]);
    }
    if (code?.startsWith('FST_')) {
      throw new AppError('VALIDATION_ERROR', undefined, [{ field: fileField, message: 'multipart の形式が正しくありません。' }]);
    }
    throw err;
  }
  return { file, fields };
}

/** Content-Type が multipart/form-data か */
export function isMultipart(request: FastifyRequest): boolean {
  return String(request.headers['content-type'] ?? '').toLowerCase().startsWith('multipart/form-data');
}
