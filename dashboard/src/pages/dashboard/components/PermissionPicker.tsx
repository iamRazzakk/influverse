import React from 'react';
import { ShieldCheck } from 'lucide-react';
import { PERMISSION_GROUPS } from '@/lib/permissions';
import type { AdminRole, Permission } from '@/types/admin.types';
import { cn } from '@/lib/utils';

/**
 * Team page: which dashboard pages (and actions on them) an admin / moderator gets.
 * - Ticking an action also ticks its page (an action is useless without seeing the page).
 * - Unticking a page also unticks its actions.
 * Super admins always have full access, so the list is replaced by a note.
 */
export const PermissionPicker: React.FC<{
  role: AdminRole;
  value: Permission[];
  onChange: (next: Permission[]) => void;
  /** Shown next to the title, e.g. "Reset to role defaults". */
  headerAction?: React.ReactNode;
}> = ({ role, value, onChange, headerAction }) => {
  if (role === 'super_admin') {
    return (
      <div className="p-3 bg-neutral-50 border border-neutral-200 rounded-xl flex items-start gap-2.5">
        <ShieldCheck className="w-4 h-4 text-neutral-600 shrink-0 mt-0.5" />
        <p className="text-[11px] text-neutral-700 leading-relaxed font-medium">
          Super admins always have access to every page, including Team management.
        </p>
      </div>
    );
  }

  const selected = new Set(value);
  const toggle = (key: Permission, on: boolean, group: (typeof PERMISSION_GROUPS)[number]) => {
    const next = new Set(selected);
    if (key === group.page.key) {
      if (on) next.add(key);
      else [group.page.key, ...group.actions.map((a) => a.key)].forEach((k) => next.delete(k));
    } else if (on) {
      next.add(key);
      next.add(group.page.key);
    } else {
      next.delete(key);
    }
    onChange([...next]);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label className="text-xs font-semibold uppercase tracking-wider text-neutral-600">Page access</label>
        {headerAction}
      </div>
      <div className="max-h-72 overflow-y-auto border border-neutral-200 rounded-xl divide-y divide-neutral-100">
        {PERMISSION_GROUPS.map((group) => {
          const pageOn = selected.has(group.page.key);
          return (
            <div key={group.label} className="p-3 space-y-2">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-0.5 accent-neutral-900"
                  checked={pageOn}
                  onChange={(e) => toggle(group.page.key, e.target.checked, group)}
                />
                <span>
                  <span className="block text-xs font-extrabold text-neutral-900">{group.label}</span>
                  <span className="block text-[11px] text-neutral-500 font-medium">{group.page.label}</span>
                </span>
              </label>
              {group.actions.length > 0 && (
                <div className="pl-6 grid gap-1.5">
                  {group.actions.map((action) => (
                    <label
                      key={action.key}
                      className={cn('flex items-center gap-2 cursor-pointer text-[11px] font-semibold', pageOn ? 'text-neutral-700' : 'text-neutral-400')}
                    >
                      <input
                        type="checkbox"
                        className="accent-neutral-900"
                        checked={selected.has(action.key)}
                        onChange={(e) => toggle(action.key, e.target.checked, group)}
                      />
                      {action.label}
                    </label>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <p className="text-[11px] text-neutral-500 font-medium">
        The server checks this on every request. Changes apply right away, without the admin signing out.
      </p>
    </div>
  );
};
