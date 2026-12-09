import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../plugins/auth.js';
import {
  createDeliveryNote,
  deliveryNoteFile,
  listDeliveryNotes,
  sendDeliveryNote,
} from '../services/deliveryNoteService.js';
import {
  cancelShipment,
  confirmShipment,
  createShipment,
  getShipmentDto,
  listShipments,
  shipmentLabel,
  updateShipment,
} from '../services/shipmentService.js';
import { DateStr, PageQuery, ReasonRequest } from './cases.js';

const ALL_STAFF = ['SALES', 'PRODUCTION', 'ACCOUNTING', 'SHIPPING', 'ADMIN'] as const;

const ShipmentIdParam = z.object({ shipmentId: z.coerce.number().int().positive() });
const NoteIdParam = z.object({ deliveryNoteId: z.coerce.number().int().positive() });

const ShipmentFields = {
  shipmentDate: DateStr,
  quantity: z.number().int().min(1).max(9999999),
  deliveryAddressId: z.number().int(),
  carrierId: z.number().int().nullish(),
  trackingNo: z.string().max(50).nullish(),
  nextScheduledDate: DateStr.nullish(),
  note: z.string().max(1000).nullish(),
};

const ShipmentCreate = z.object({ orderId: z.number().int(), ...ShipmentFields });
const ShipmentUpdate = z
  .object({ version: z.number().int(), ...ShipmentFields })
  .partial()
  .required({ version: true })
  .strict();

const ListQuery = z.object({
  status: z.enum(['PLANNED', 'SHIPPED', 'CANCELLED']).optional(),
  orderId: z.coerce.number().int().optional(),
  from: DateStr.optional(),
  to: DateStr.optional(),
  ...PageQuery,
});

const ConfirmRequest = z.object({ version: z.number().int(), trackingNo: z.string().max(50).optional() });
const NoteCreate = z.object({ formatId: z.number().int().optional() });
const NoteListQuery = z.object({
  shipmentId: z.coerce.number().int().optional(),
  sent: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  ...PageQuery,
});

const attachment = (fileName: string) => `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`;

export async function shipmentRoutes(app: FastifyInstance): Promise<void> {
  // operationId: listShipments
  app.get('/shipments', async (request) => {
    requireRole(request, ...ALL_STAFF);
    return listShipments(app.prisma, ListQuery.parse(request.query ?? {}));
  });

  // operationId: createShipment
  app.post('/shipments', async (request, reply) => {
    const user = requireRole(request, 'SHIPPING', 'ADMIN');
    const body = ShipmentCreate.parse(request.body ?? {});
    return reply.status(201).send(await createShipment(app.prisma, body, user));
  });

  // operationId: getShipment
  app.get('/shipments/:shipmentId', async (request) => {
    requireRole(request, ...ALL_STAFF);
    const { shipmentId } = ShipmentIdParam.parse(request.params);
    return getShipmentDto(app.prisma, shipmentId);
  });

  // operationId: updateShipment（PLANNED のみ）
  app.patch('/shipments/:shipmentId', async (request) => {
    const user = requireRole(request, 'SHIPPING', 'ADMIN');
    const { shipmentId } = ShipmentIdParam.parse(request.params);
    return updateShipment(app.prisma, shipmentId, ShipmentUpdate.parse(request.body ?? {}), user);
  });

  // operationId: confirmShipment（T07/T08）
  app.post('/shipments/:shipmentId/confirm', async (request) => {
    const user = requireRole(request, 'SHIPPING', 'ADMIN');
    const { shipmentId } = ShipmentIdParam.parse(request.params);
    return confirmShipment(app.prisma, shipmentId, ConfirmRequest.parse(request.body ?? {}), user);
  });

  // operationId: cancelShipment（T13）
  app.post('/shipments/:shipmentId/cancel', async (request) => {
    const user = requireRole(request, 'SHIPPING', 'ADMIN');
    const { shipmentId } = ShipmentIdParam.parse(request.params);
    return cancelShipment(app.prisma, shipmentId, ReasonRequest.parse(request.body ?? {}), user);
  });

  // operationId: getShipmentLabel
  app.get('/shipments/:shipmentId/label', async (request, reply) => {
    requireRole(request, 'SHIPPING', 'ADMIN');
    const { shipmentId } = ShipmentIdParam.parse(request.params);
    const { fileName, content } = await shipmentLabel(app.prisma, shipmentId);
    return reply.type('application/pdf').header('content-disposition', attachment(fileName)).send(content);
  });

  // operationId: createDeliveryNote（F09-01）
  app.post('/shipments/:shipmentId/delivery-notes', async (request, reply) => {
    const user = requireRole(request, 'SALES', 'SHIPPING', 'ADMIN');
    const { shipmentId } = ShipmentIdParam.parse(request.params);
    const { formatId } = NoteCreate.parse(request.body ?? {});
    return reply.status(201).send(await createDeliveryNote(app.prisma, shipmentId, formatId, user));
  });

  // operationId: listDeliveryNotes
  app.get('/delivery-notes', async (request) => {
    requireRole(request, ...ALL_STAFF);
    return listDeliveryNotes(app.prisma, NoteListQuery.parse(request.query ?? {}));
  });

  // operationId: downloadDeliveryNote
  app.get('/delivery-notes/:deliveryNoteId/file', async (request, reply) => {
    requireRole(request, ...ALL_STAFF);
    const { deliveryNoteId } = NoteIdParam.parse(request.params);
    const { fileName, content } = await deliveryNoteFile(app.prisma, deliveryNoteId);
    return reply
      .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', attachment(fileName))
      .send(content);
  });

  // operationId: sendDeliveryNote（F09-03）
  app.post('/delivery-notes/:deliveryNoteId/send', async (request) => {
    const user = requireRole(request, 'SALES', 'ADMIN');
    const { deliveryNoteId } = NoteIdParam.parse(request.params);
    return sendDeliveryNote(app.prisma, deliveryNoteId, user);
  });
}
