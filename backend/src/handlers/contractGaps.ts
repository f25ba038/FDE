import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';
import { deliveryNoteFile } from '../services/deliveryNoteService.js';

/**
 * openapi.yaml にあって、まだルートが無かった操作をまとめる（test/contract/routes.test.ts で検出）。
 * 既存の handlers を触らずに、既存のサービス関数を呼ぶ形で埋める。
 * 担当ファイルへ移すときは、ここから消して契約テストが通ることを確認する。
 */

const NoteIdParam = z.object({ deliveryNoteId: z.coerce.number().int().positive() });

const attachment = (fileName: string) => `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`;

export async function contractGapRoutes(app: FastifyInstance): Promise<void> {
  // operationId: downloadPortalDeliveryNote（CUSTOMER。自社の、送付済みの納品明細だけ）
  app.get('/portal/delivery-notes/:deliveryNoteId/file', async (request, reply) => {
    const user = requireRole(request, 'CUSTOMER');
    if (!user.customerId) throw new AppError('FORBIDDEN');
    const { deliveryNoteId } = NoteIdParam.parse(request.params);

    // 他社の納品明細・未送付の納品明細は存在を明かさず 404
    const owned = await app.prisma.deliveryNote.findFirst({
      where: {
        id: deliveryNoteId,
        sentAt: { not: null },
        shipment: { order: { case: { customerId: user.customerId } } },
      },
      select: { id: true },
    });
    if (!owned) throw new AppError('NOT_FOUND', '納品明細が見つかりません。');

    const { fileName, content } = await deliveryNoteFile(app.prisma, deliveryNoteId);
    return reply
      .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', attachment(fileName))
      .send(content);
  });
}
