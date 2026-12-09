import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { IMPORT_TYPES } from '../imports/common.js';
import { getImport, listImports, MAX_IMPORT_BYTES, runImport } from '../imports/runner.js';
import { isMultipart, readMultipart } from '../lib/multipart.js';
import { requireRole } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';

const ImportType = z.enum(IMPORT_TYPES);
const Bool = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1');

/** JSON で送る場合（multipart が使えないクライアント向け） */
const JsonImport = z.object({
  importType: ImportType,
  fileName: z.string().min(1).max(200),
  contentBase64: z.string().min(1),
  dryRun: Bool.default(true),
});

export async function importRoutes(app: FastifyInstance): Promise<void> {
  // operationId: listImports
  app.get('/imports', async (request) => {
    requireRole(request, 'ADMIN');
    return listImports(app.prisma);
  });

  // operationId: createImport（multipart: importType, file, dryRun=true。dryRun=true は検証のみ）
  app.post('/imports', async (request, reply) => {
    const user = requireRole(request, 'ADMIN');
    let input;
    if (isMultipart(request)) {
      const { file, fields } = await readMultipart(request, { maxBytes: MAX_IMPORT_BYTES });
      const f = z
        .object({ importType: ImportType, dryRun: Bool.default(true) })
        .parse({ importType: fields.importType, dryRun: fields.dryRun || undefined });
      if (!file || file.content.length === 0) {
        throw new AppError('VALIDATION_ERROR', undefined, [{ field: 'file', message: 'ファイルを選んでください。' }]);
      }
      input = { importType: f.importType, dryRun: f.dryRun, fileName: file.fileName, content: file.content };
    } else {
      const b = JsonImport.parse(request.body ?? {});
      input = { importType: b.importType, dryRun: b.dryRun, fileName: b.fileName, content: Buffer.from(b.contentBase64, 'base64') };
    }
    return reply.status(201).send(await runImport(app.prisma, input, user.id));
  });

  // operationId: getImport
  app.get('/imports/:importId', async (request) => {
    requireRole(request, 'ADMIN');
    const { importId } = z.object({ importId: z.coerce.number().int().positive() }).parse(request.params);
    return getImport(app.prisma, importId);
  });
}
