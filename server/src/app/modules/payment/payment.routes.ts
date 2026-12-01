import express, { Request, Response } from "express";
import { StatusCodes } from "http-status-codes";
import { z } from "zod";
import catchAsync from "../../../shared/catchAsync";
import sendResponse from "../../../shared/sendResponse";
import { zPagination } from "../../../shared/zod";
import { adminAuth, userAuth } from "../../middlewares/auth";
import validateRequest from "../../middlewares/validateRequest";
import { PERMISSION } from "../admin/admin.constant";
import { AuditService } from "../audit/audit.service";
import { PayoutService } from "../payout/payout.service";
import { PaymentService } from "./payment.service";
import { PaymentHistoryService } from "./payment.history.service";

/** `/payments` — the logged-in brand's payment history. */
export const PaymentRoutes = express.Router();

PaymentRoutes.get(
  "/me",
  userAuth("brand"),
  catchAsync(async (req: Request, res: Response) => {
    sendResponse(res, { statusCode: StatusCodes.OK, data: await PaymentHistoryService.listForBrand(req.user!.id) });
  }),
);

PaymentRoutes.get(
  "/:paymentId/stripe-document",
  userAuth("brand"),
  validateRequest(z.object({ params: z.object({ paymentId: z.string().regex(/^[a-f0-9]{24}$/i) }) })),
  catchAsync(async (req: Request, res: Response) => {
    sendResponse(res, { statusCode: StatusCodes.OK, data: await PaymentService.stripeDocument(req.user!.id, req.params.paymentId) });
  }),
);

/** `/admin/transactions` — brand payments or creator payouts, with platform totals. */
export const AdminTransactionRoutes = express.Router();

AdminTransactionRoutes.post(
  "/payouts/:payoutId/retry",
  adminAuth(PERMISSION.transactionsRetryPayout),
  validateRequest(z.object({ params: z.object({ payoutId: z.string().regex(/^[a-f0-9]{24}$/i) }) })),
  catchAsync(async (req: Request, res: Response) => {
    const data = await PayoutService.retryFailedPayout(req.params.payoutId);
    await AuditService.record(req, {
      action: "payout.retry",
      targetType: "payout",
      targetId: req.params.payoutId,
      after: { status: data?.status },
    });
    sendResponse(res, { statusCode: StatusCodes.OK, message: "Payout retry submitted", data });
  }),
);

/** "Release now": send a payout that is still in its hold period (same permission as Retry). */
AdminTransactionRoutes.post(
  "/payouts/:payoutId/release",
  adminAuth(PERMISSION.transactionsRetryPayout),
  validateRequest(z.object({ params: z.object({ payoutId: z.string().regex(/^[a-f0-9]{24}$/i) }) })),
  catchAsync(async (req: Request, res: Response) => {
    const data = await PayoutService.releaseNow(req.params.payoutId, req.admin!.id);
    await AuditService.record(req, {
      action: "payout.release_early",
      targetType: "payout",
      targetId: req.params.payoutId,
      targetCode: data.code,
      before: { heldUntil: data.heldUntil },
      after: { status: data.status },
    });
    sendResponse(res, { statusCode: StatusCodes.OK, message: data.message, data });
  }),
);

AdminTransactionRoutes.get(
  "/",
  adminAuth(PERMISSION.transactionsView),
  validateRequest(
    z.object({ query: z.object({ tab: z.enum(["payments", "payouts"]).default("payments"), q: z.string().trim().min(2).max(40).optional(), ...zPagination }) }),
  ),
  catchAsync(async (req: Request, res: Response) => {
    const { items, meta, stats } = await PaymentHistoryService.adminList(req.query as any);
    sendResponse(res, { statusCode: StatusCodes.OK, data: { items, stats }, meta });
  }),
);
