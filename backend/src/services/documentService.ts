import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import type { Document, Prisma, PrismaClient } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

export type DocType = 'QUOTE' | 'WORK_ORDER' | 'DELIVERY_NOTE' | 'INVOICE' | 'LABEL' | 'REPORT' | 'CSV';

/** 保存先のルート（環境変数 STORAGE_DIR、既定 backend/storage） */
export function storageDir(): string {
  return resolve(process.env.STORAGE_DIR ?? 'storage');
}

export interface SaveDocumentInput {
  docType: DocType;
  /** ダウンロード時のファイル名（例 見積書_Q2612-0001.pdf） */
  fileName: string;
  content: Buffer;
  generatedBy?: number | null;
}

/**
 * 生成した帳票を STORAGE_DIR/documents/YYYYMM/<uuid>.<拡張子> に保存し、documents に
 * パス（STORAGE_DIR からの相対・区切りは /）と SHA-256 を記録する。発行済みの帳票は上書きしない（毎回新しいファイル）。
 * 作成した documents 行を返す。業務データと同じトランザクション（tx）で呼んでよい（ファイルはロールバックされない）。
 */
export async function saveDocument(db: Db, input: SaveDocumentInput): Promise<Document> {
  const sha256 = createHash('sha256').update(input.content).digest('hex');
  const now = new Date();
  const month = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
  const relDir = `documents/${month}`;
  const storedPath = `${relDir}/${randomUUID()}${extname(input.fileName).toLowerCase()}`;
  await mkdir(join(storageDir(), relDir), { recursive: true });
  await writeFile(join(storageDir(), storedPath), input.content);
  return db.document.create({
    data: {
      docType: input.docType,
      fileName: input.fileName,
      storedPath,
      sha256,
      generatedBy: input.generatedBy ?? null,
      generatedAt: now,
    },
  });
}

/** documents の行からファイルを読み出す（ダウンロード用） */
export async function readDocument(doc: Pick<Document, 'storedPath'>): Promise<Buffer> {
  return readFile(join(storageDir(), doc.storedPath));
}
