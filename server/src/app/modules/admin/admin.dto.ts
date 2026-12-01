/**
 * Admin fields safe to return to the dashboard (matches dashboard `AdminUser` type).
 * Used as a projection so secrets never leave the database.
 */
import { effectivePermissions } from "./admin.constant";

export const ADMIN_PUBLIC_PROJECTION =
  "code email name avatar role permissions status twoFactorEnabled lastLoginAt invitedBy createdAt";

export const toAdminDto = (admin: Record<string, any>) => ({
  id: String(admin._id),
  code: admin.code,
  name: admin.name,
  email: admin.email,
  avatar: admin.avatar ?? null,
  role: admin.role,
  /** What this admin can actually do (role defaults or the custom list). The dashboard hides pages from this. */
  permissions: effectivePermissions(admin.role, admin.permissions),
  /** True when a super admin picked the access by hand instead of using the role's defaults. */
  customPermissions: admin.role !== "super_admin" && Array.isArray(admin.permissions),
  status: admin.status,
  twoFactorEnabled: Boolean(admin.twoFactorEnabled),
  lastLogin: admin.lastLoginAt ?? null,
  createdAt: admin.createdAt,
});
