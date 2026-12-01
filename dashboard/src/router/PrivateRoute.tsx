import React from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAppSelector } from '@/store/hooks';
import { ROUTES } from '@/constants/routes';
import { can, firstAllowedPath, PAGE_PERMISSION } from '@/lib/permissions';

export const PrivateRoute: React.FC = () => {
  const status = useAppSelector((state) => state.auth.status);
  const location = useLocation();

  // Still restoring the session from the refresh cookie — don't bounce to login yet.
  if (status === 'checking') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-neutral-50">
        <Loader2 className="w-6 h-6 animate-spin text-neutral-400" />
      </div>
    );
  }

  if (status !== 'authenticated') {
    return <Navigate to={ROUTES.AUTH.LOGIN} replace state={{ from: location.pathname }} />;
  }

  return <Outlet />;
};

/** Login / forgot-password pages: an already logged-in admin goes straight to the dashboard. */
export const GuestRoute: React.FC = () => {
  const status = useAppSelector((state) => state.auth.status);
  const admin = useAppSelector((state) => state.auth.currentUser);
  if (status === 'authenticated') return <Navigate to={firstAllowedPath(admin)} replace />;
  return <Outlet />;
};

/**
 * A page this admin was not given (typed URL, old bookmark) → their first allowed page.
 * Only cosmetic: the server refuses the page's API calls anyway.
 */
export const RequirePermission: React.FC<{ path: string; children: React.ReactElement }> = ({ path, children }) => {
  const admin = useAppSelector((state) => state.auth.currentUser);
  const permission = PAGE_PERMISSION[path] ?? null;
  if (can(admin, permission)) return children;
  const fallback = firstAllowedPath(admin);
  return fallback === path ? <Navigate to={ROUTES.DASHBOARD.SETTINGS} replace /> : <Navigate to={fallback} replace />;
};
