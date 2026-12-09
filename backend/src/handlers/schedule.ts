import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../plugins/auth.js';
import { answerInquiry, createInquiry, listInquiries } from '../services/caseService.js';
import {
  createReservation,
  getAvailability,
  listReservations,
  releaseReservationById,
  updateReservation,
} from '../services/scheduleService.js';
import { DateStr, IdParam, PageQuery, ReasonRequest } from './cases.js';

const ALL_STAFF = ['SALES', 'PRODUCTION', 'ACCOUNTING', 'SHIPPING', 'ADMIN'] as const;

const DateTime = z
  .string()
  .datetime({ offset: true, message: '日時は ISO 8601 形式で入力してください。' })
  .transform((s) => new Date(s));
const ProcessType = z.enum(['PREPRESS', 'PRINT', 'PROCESSING', 'OUTSOURCE']);

const Slot = z.object({
  equipmentId: z.number().int(),
  processType: ProcessType,
  plannedStart: DateTime,
  plannedEnd: DateTime,
  assigneeUserId: z.number().int().nullish(),
  note: z.string().nullish(),
});

const InquiryCreate = z.object({
  requestedDueDate: DateStr,
  message: z.string().max(1000).optional(),
});

const InquiryList = z.object({
  status: z.enum(['OPEN', 'ANSWERED', 'CANCELLED']).optional(),
  caseId: z.coerce.number().int().optional(),
  ...PageQuery,
});

const Answer = z.object({
  answer: z.enum(['AVAILABLE', 'ALTERNATIVE']),
  answeredDueDate: DateStr,
  answerMessage: z.string().max(1000).optional(),
  reservations: z.array(Slot).min(1),
});

const ReservationList = z.object({
  from: DateStr,
  to: DateStr,
  equipmentId: z.coerce.number().int().optional(),
  caseId: z.coerce.number().int().optional(),
  includeReleased: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

const ReservationCreate = Slot.extend({
  caseId: z.number().int(),
  purpose: z.enum(['NORMAL', 'REPRINT', 'REMAINDER']),
  workOrderId: z.number().int().nullish(),
});

const ReservationUpdate = z
  .object({
    version: z.number().int(),
    equipmentId: z.number().int().optional(),
    plannedStart: DateTime.optional(),
    plannedEnd: DateTime.optional(),
    assigneeUserId: z.number().int().nullish(),
    actualStart: DateTime.nullish(),
    actualEnd: DateTime.nullish(),
    note: z.string().nullish(),
  })
  .strict();

const ReservationIdParam = z.object({ reservationId: z.coerce.number().int().positive() });
const InquiryIdParam = z.object({ inquiryId: z.coerce.number().int().positive() });

const AvailabilityQuery = z.object({
  equipmentId: z.coerce.number().int(),
  from: DateStr,
  to: DateStr,
  durationMinutes: z.coerce.number().int().min(15).optional(),
});

export async function scheduleRoutes(app: FastifyInstance): Promise<void> {
  // operationId: createDueDateInquiry
  app.post('/cases/:caseId/due-date-inquiries', async (request, reply) => {
    const user = requireRole(request, 'SALES', 'ADMIN');
    const { caseId } = IdParam.parse(request.params);
    const body = InquiryCreate.parse(request.body ?? {});
    return reply.status(201).send(await createInquiry(app.prisma, caseId, body, user));
  });

  // operationId: listDueDateInquiries
  app.get('/due-date-inquiries', async (request) => {
    requireRole(request, ...ALL_STAFF);
    return listInquiries(app.prisma, InquiryList.parse(request.query ?? {}));
  });

  // operationId: answerDueDateInquiry
  app.post('/due-date-inquiries/:inquiryId/answer', async (request) => {
    const user = requireRole(request, 'PRODUCTION', 'ADMIN');
    const { inquiryId } = InquiryIdParam.parse(request.params);
    return answerInquiry(app.prisma, inquiryId, Answer.parse(request.body ?? {}), user);
  });

  // operationId: listReservations
  app.get('/schedule/reservations', async (request) => {
    requireRole(request, ...ALL_STAFF);
    return listReservations(app.prisma, ReservationList.parse(request.query ?? {}));
  });

  // operationId: createReservation
  app.post('/schedule/reservations', async (request, reply) => {
    const user = requireRole(request, 'PRODUCTION', 'ADMIN');
    const body = ReservationCreate.parse(request.body ?? {});
    return reply.status(201).send(await createReservation(app.prisma, body, user));
  });

  // operationId: updateReservation
  app.patch('/schedule/reservations/:reservationId', async (request) => {
    requireRole(request, 'PRODUCTION', 'ADMIN');
    const { reservationId } = ReservationIdParam.parse(request.params);
    return updateReservation(app.prisma, reservationId, ReservationUpdate.parse(request.body ?? {}));
  });

  // operationId: releaseReservation
  app.post('/schedule/reservations/:reservationId/release', async (request) => {
    const user = requireRole(request, 'PRODUCTION', 'ADMIN');
    const { reservationId } = ReservationIdParam.parse(request.params);
    return releaseReservationById(app.prisma, reservationId, ReasonRequest.parse(request.body ?? {}), user);
  });

  // operationId: getAvailability
  app.get('/schedule/availability', async (request) => {
    requireRole(request, ...ALL_STAFF);
    return getAvailability(app.prisma, AvailabilityQuery.parse(request.query ?? {}));
  });
}
