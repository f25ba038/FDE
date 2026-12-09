/**
 * 案件の添付ファイル（入稿データ・指示書など）。STORAGE_DIR/attachments/<caseId>/<uuid>.<拡張子> に保存する。
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import type { Attachment, Prisma, PrismaClient } from '@prisma/client';
import { AppError } from '../plugins/errorHandler.js';
import { addActivity, type Actor } from './caseService.js';
import { storageDir } from './documentService.js';

type Db = PrismaClient | Prisma.TransactionClient;

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export interface UploadedFile {
  fileName: string;
  contentType: string | null;
  content: Buffer;
}

/**
 * multipart/form-data の本文から、name="file" のパートを取り出す（@fastify/multipart を入れていないための最小実装）。
 * TODO: @fastify/multipart を package.json に入れたら置き換える（ストリーミング・大きいファイル対応）。
 */
export function parseMultipartFile(body: Buffer, contentType: string, field = 'file'): UploadedFile | null {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = m?.[1] ?? m?.[2];
  if (!boundary) return null;
  const delimiter = Buffer.from(`--${boundary}`);
  let pos = body.indexOf(delimiter);
  while (pos !== -1) {
    const start = pos + delimiter.length;
    if (body.subarray(start, start + 2).toString() === '--') break; // 終端
    const headerEnd = body.indexOf('\r\n\r\n', start);
    if (headerEnd === -1) break;
    const headers = body.subarray(start, headerEnd).toString('utf8');
    const next = body.indexOf(delimiter, headerEnd + 4);
    if (next === -1) break;
    const disp = /content-disposition:[^\r\n]*/i.exec(headers)?.[0] ?? '';
    const name = /\bname="([^"]*)"/i.exec(disp)?.[1];
    const fileNameStar = /filename\*=UTF-8''([^;\r\n]+)/i.exec(disp)?.[1];
    const fileName = fileNameStar ? decodeURIComponent(fileNameStar) : /filename="([^"]*)"/i.exec(disp)?.[1];
    if (name === field && fileName != null) {
      const ct = /content-type:\s*([^\r\n]+)/i.exec(headers)?.[1]?.trim() ?? null;
      // 本文の末尾の CRLF（区切りの直前）を除く
      return { fileName, contentType: ct, content: body.subarray(headerEnd + 4, next - 2) };
    }
    pos = next;
  }
  return null;
}

async function userName(db: Db, id: number | null): Promise<string | null> {
  if (id == null) return null;
  return (await db.user.findUnique({ where: { id }, select: { name: true } }))?.name ?? null;
}

function toDto(a: Attachment, uploadedByName: string | null) {
  return {
    id: a.id,
    caseId: a.caseId,
    fileName: a.fileName,
    sizeBytes: a.sizeBytes ?? 0,
    contentType: a.contentType,
    uploadedByName,
    uploadedAt: a.createdAt.toISOString(),
  };
}

export async function listAttachments(db: Db, caseId: number) {
  const c = await db.case.findUnique({ where: { id: caseId }, select: { id: true } });
  if (!c) throw new AppError('NOT_FOUND', '案件が見つかりません。');
  const rows = await db.attachment.findMany({ where: { caseId }, orderBy: { id: 'desc' } });
  const ids = [...new Set(rows.map((r) => r.uploadedBy).filter((x): x is number => x != null))];
  const users = await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
  const names = new Map(users.map((u) => [u.id, u.name]));
  return { items: rows.map((r) => toDto(r, r.uploadedBy != null ? (names.get(r.uploadedBy) ?? null) : null)) };
}

export async function uploadAttachment(prisma: PrismaClient, caseId: number, file: UploadedFile, actor: Actor) {
  const c = await prisma.case.findUnique({ where: { id: caseId }, select: { id: true } });
  if (!c) throw new AppError('NOT_FOUND', '案件が見つかりません。');
  const fileName = basename(file.fileName.replace(/\\/g, '/')).trim();
  if (!fileName) throw new AppError('VALIDATION_ERROR', undefined, [{ field: 'file', message: 'ファイル名がありません。' }]);
  if (file.content.length === 0) throw new AppError('VALIDATION_ERROR', undefined, [{ field: 'file', message: '空のファイルです。' }]);
  if (file.content.length > MAX_ATTACHMENT_BYTES) {
    throw new AppError('VALIDATION_ERROR', undefined, [{ field: 'file', message: 'ファイルは 20MB 以下にしてください。' }]);
  }
  const relDir = `attachments/${caseId}`;
  const storedPath = `${relDir}/${randomUUID()}${extname(fileName).toLowerCase()}`;
  await mkdir(join(storageDir(), relDir), { recursive: true });
  await writeFile(join(storageDir(), storedPath), file.content);
  const a = await prisma.$transaction(async (tx) => {
    const created = await tx.attachment.create({
      data: {
        caseId,
        fileName,
        storedPath,
        sizeBytes: file.content.length,
        contentType: file.contentType,
        uploadedBy: actor.id,
      },
    });
    await addActivity(tx, caseId, 'ATTACHMENT_ADDED', `ファイル「${fileName}」を添付しました`, actor.id, { attachmentId: created.id });
    return created;
  });
  return toDto(a, await userName(prisma, actor.id));
}

export async function readAttachment(db: Db, attachmentId: number) {
  const a = await db.attachment.findUnique({ where: { id: attachmentId } });
  if (!a) throw new AppError('NOT_FOUND', '添付ファイルが見つかりません。');
  return { attachment: a, content: await readFile(join(storageDir(), a.storedPath)) };
}
