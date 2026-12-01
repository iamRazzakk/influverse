import { ROUTES } from '@/constants/routes';
import { useAppSelector } from '@/store/hooks';
import type { AdminRole, AdminUser, Permission } from '@/types/admin.types';

/**
 * Dashboard side of admin access (mirrors server/src/app/modules/admin/admin.constant.ts).
 *
 * The server checks every API call against the admin's permissions, so this file only decides what
 * to SHOW: which sidebar links, which pages, which checkboxes on the Team page. Hiding something here
 * never grants or removes access by itself.
 */

export const PERMISSION = {
  dashboardView: 'dashboard.view',
  usersView: 'users.view',
  usersSuspend: 'users.suspend',
  verificationManage: 'verification.manage',
  ticketsManage: 'tickets.manage',
  ordersView: 'orders.view',
  ordersNudge: 'orders.nudge',
  ordersForceRelease: 'orders.force_release',
  ordersExtend: 'orders.extend',
  ordersEscalate: 'orders.escalate',
  disputesArbitrate: 'disputes.arbitrate',
  transactionsView: 'transactions.view',
  transactionsExport: 'transactions.export',
  transactionsRetryPayout: 'transactions.retry_payout',
  cmsManage: 'cms.manage',
  creatorsApprove: 'creators.approve',
  settingsManage: 'settings.manage',
  teamManage: 'team.manage',
} as const satisfies Record<string, Permission>;

const MODERATOR: Permission[] = [
  PERMISSION.dashboardView,
  PERMISSION.usersView,
  PERMISSION.usersSuspend,
  PERMISSION.verificationManage,
  PERMISSION.ticketsManage,
  PERMISSION.ordersView,
  PERMISSION.ordersNudge,
];

const ADMIN: Permission[] = [
  ...MODERATOR,
  PERMISSION.ordersForceRelease,
  PERMISSION.ordersExtend,
  PERMISSION.ordersEscalate,
  PERMISSION.disputesArbitrate,
  PERMISSION.transactionsView,
  PERMISSION.transactionsRetryPayout,
  PERMISSION.transactionsExport,
  PERMISSION.cmsManage,
  PERMISSION.creatorsApprove,
];

/** What each role gets when no custom access is picked (pre-ticks the Team page checkboxes). */
export const ROLE_DEFAULT_PERMISSIONS: Record<Exclude<AdminRole, 'super_admin'>, Permission[]> = {
  moderator: MODERATOR,
  admin: ADMIN,
};

/** Which permission opens each page. Settings (own profile / password) is open to every admin. */
export const PAGE_PERMISSION: Record<string, Permission | null> = {
  [ROUTES.DASHBOARD.OVERVIEW]: PERMISSION.dashboardView,
  [ROUTES.DASHBOARD.USERS]: PERMISSION.usersView,
  [ROUTES.DASHBOARD.VERIFICATION]: PERMISSION.verificationManage,
  [ROUTES.DASHBOARD.ORDERS]: PERMISSION.ordersView,
  [ROUTES.DASHBOARD.TRANSACTIONS]: PERMISSION.transactionsView,
  [ROUTES.DASHBOARD.TICKETS]: PERMISSION.ticketsManage,
  [ROUTES.DASHBOARD.CMS]: PERMISSION.cmsManage,
  [ROUTES.DASHBOARD.TEAM]: PERMISSION.teamManage,
  [ROUTES.DASHBOARD.SETTINGS]: null,
};

/**
 * Team page checkboxes, one group per dashboard page. `page` opens the page; `actions` are what the
 * admin may do there and only make sense together with `page`. `team.manage` is not listed: only
 * super admins manage the team, and the server refuses to grant it.
 */
export const PERMISSION_GROUPS: {
  label: string;
  page: { key: Permission; label: string };
  actions: { key: Permission; label: string }[];
}[] = [
  { label: 'Overview', page: { key: PERMISSION.dashboardView, label: 'See the overview page' }, actions: [] },
  {
    label: 'Users',
    page: { key: PERMISSION.usersView, label: 'See users' },
    actions: [
      { key: PERMISSION.usersSuspend, label: 'Suspend / ban users' },
      { key: PERMISSION.creatorsApprove, label: 'Approve creators & feature profiles' },
    ],
  },
  { label: 'Verifications', page: { key: PERMISSION.verificationManage, label: 'Review verification requests' }, actions: [] },
  {
    label: 'Orders',
    page: { key: PERMISSION.ordersView, label: 'See orders' },
    actions: [
      { key: PERMISSION.ordersNudge, label: 'Nudge brand / creator' },
      { key: PERMISSION.ordersExtend, label: 'Extend deadlines' },
      { key: PERMISSION.ordersEscalate, label: 'Escalate to dispute' },
      { key: PERMISSION.ordersForceRelease, label: 'Force-release escrow' },
    ],
  },
  {
    label: 'Transactions',
    page: { key: PERMISSION.transactionsView, label: 'See transactions' },
    actions: [
      { key: PERMISSION.transactionsExport, label: 'Export CSV' },
      { key: PERMISSION.transactionsRetryPayout, label: 'Retry failed payouts & release held payouts early' },
    ],
  },
  {
    label: 'Support',
    page: { key: PERMISSION.ticketsManage, label: 'Handle support chats & tickets' },
    actions: [{ key: PERMISSION.disputesArbitrate, label: 'Decide disputes (release / refund money)' }],
  },
  { label: 'CMS', page: { key: PERMISSION.cmsManage, label: 'Edit website content' }, actions: [] },
  { label: 'Settings', page: { key: PERMISSION.settingsManage, label: 'See the admin activity log' }, actions: [] },
];

/** Effective permissions of an admin (super admins can do everything). */
export const permissionsOf = (admin: AdminUser | null | undefined): Permission[] => {
  if (!admin) return [];
  if (admin.role === 'super_admin') return Object.values(PERMISSION);
  return admin.permissions ?? ROLE_DEFAULT_PERMISSIONS[admin.role] ?? [];
};

export const can = (admin: AdminUser | null | undefined, permission: Permission | null) =>
  permission === null || (Boolean(admin) && (admin!.role === 'super_admin' || permissionsOf(admin).includes(permission)));

/** `const canExport = useCan(PERMISSION.transactionsExport)` */
export const useCan = (permission: Permission | null) => {
  const admin = useAppSelector((state) => state.auth.currentUser);
  return can(admin, permission);
};

/** First page this admin may open (Settings is always allowed) — where to send them instead of a dead end. */
export const firstAllowedPath = (admin: AdminUser | null | undefined) =>
  Object.entries(PAGE_PERMISSION).find(([, permission]) => can(admin, permission))?.[0] ?? ROUTES.DASHBOARD.SETTINGS;

/** "Elena Rostova · ADM-10003" — admins can share a name, the code is unique. */
export const adminLabel = (admin: { name?: string; code?: string } | null | undefined) =>
  [admin?.name || 'Admin', admin?.code].filter(Boolean).join(' · ');
