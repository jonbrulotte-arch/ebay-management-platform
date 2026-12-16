'use client';

import { KeyRound, Mail, Trash2, UserCheck, UserX } from 'lucide-react';
import { useActionState, useRef } from 'react';
import { FormMessage, Label, SubmitButton } from '@/components/form';
import { EmptyRow, Table, Td, Th, Tr } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { inviteAction, userAction } from './actions';

type Role = { id: number; name: string };
type User = {
  id: number;
  email: string;
  name: string;
  status: string;
  roleId: number;
  roleName: string;
  lastLoginAt: string | null;
  locked: boolean;
};

export const selectClass =
  'h-9 rounded-md border border-gray-300 bg-white px-2 text-sm text-gray-900 shadow-sm focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-none';

export function InviteForm({ roles }: { roles: Role[] }) {
  const [state, action] = useActionState(inviteAction, undefined);
  const form = useRef<HTMLFormElement>(null);
  return (
    <Card>
      <CardHeader className="pb-4">
        <CardTitle>Invite a user</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <form ref={form} action={action} className="flex flex-wrap items-end gap-3">
          <div className="min-w-56 flex-1">
            <Label htmlFor="invite-email">Email</Label>
            <Input
              id="invite-email"
              name="email"
              type="email"
              required
              placeholder="name@company.com"
            />
          </div>
          <div className="min-w-48 flex-1">
            <Label htmlFor="invite-name" optional>
              Name
            </Label>
            <Input id="invite-name" name="name" />
          </div>
          <div>
            <Label htmlFor="invite-role">Role</Label>
            <select
              id="invite-role"
              name="roleId"
              className={selectClass}
              defaultValue={roles.find((r) => r.name === 'Viewer')?.id}
            >
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
          <SubmitButton pending="Inviting…">
            <Mail className="h-4 w-4" /> Send invitation
          </SubmitButton>
        </form>
        <FormMessage state={state} />
      </CardContent>
    </Card>
  );
}

const STATUS: Record<
  string,
  { label: string; variant: 'success' | 'warning' | 'secondary' | 'destructive' }
> = {
  active: { label: 'Active', variant: 'success' },
  invited: { label: 'Invited', variant: 'warning' },
  disabled: { label: 'Disabled', variant: 'secondary' },
};

export function UsersTable({ users, roles, meId }: { users: User[]; roles: Role[]; meId: number }) {
  const [state, action] = useActionState(userAction, undefined);
  const iconBtn = 'rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700';
  return (
    <div className="space-y-3">
      <FormMessage state={state} />
      <Table>
        <thead>
          <tr>
            <Th>User</Th>
            <Th>Role</Th>
            <Th>Status</Th>
            <Th>Last sign-in</Th>
            <Th className="text-right">Actions</Th>
          </tr>
        </thead>
        <tbody>
          {users.length ? (
            users.map((u) => {
              const canAssign = roles.some((r) => r.id === u.roleId);
              const hidden = (
                <>
                  <input type="hidden" name="userId" value={u.id} />
                  <input type="hidden" name="email" value={u.email} />
                </>
              );
              return (
                <Tr key={u.id} className={u.status === 'disabled' ? 'opacity-50' : ''}>
                  <Td>
                    <div className="font-medium">{u.name || '—'}</div>
                    <div className="text-xs text-gray-500">{u.email}</div>
                  </Td>
                  <Td>
                    {u.id === meId || !canAssign ? (
                      <span
                        title={u.id === meId ? 'Ask another Admin to change your role' : undefined}
                      >
                        {u.roleName}
                      </span>
                    ) : (
                      <form action={action} className="flex items-center gap-2">
                        {hidden}
                        <input type="hidden" name="op" value="role" />
                        <select
                          name="roleId"
                          defaultValue={u.roleId}
                          className={selectClass}
                          onChange={(e) => e.currentTarget.form?.requestSubmit()}
                          aria-label={`Role for ${u.email}`}
                        >
                          {roles.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))}
                        </select>
                      </form>
                    )}
                  </Td>
                  <Td>
                    <Badge variant={STATUS[u.status]?.variant ?? 'secondary'}>
                      {STATUS[u.status]?.label ?? u.status}
                    </Badge>
                    {u.locked ? (
                      <Badge variant="destructive" className="ml-1">
                        Locked
                      </Badge>
                    ) : null}
                  </Td>
                  <Td className="text-gray-500">
                    {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : 'Never'}
                  </Td>
                  <Td>
                    <div className="flex items-center justify-end gap-1">
                      {u.status === 'invited' ? (
                        <>
                          {canAssign ? (
                            <form action={action}>
                              {hidden}
                              <input type="hidden" name="op" value="resend" />
                              <input type="hidden" name="roleId" value={u.roleId} />
                              <button
                                type="submit"
                                className={iconBtn}
                                title="Send a new invitation"
                              >
                                <Mail className="h-4 w-4" />
                              </button>
                            </form>
                          ) : null}
                          <form
                            action={action}
                            onSubmit={(e) => {
                              if (!confirm(`Delete the invitation for ${u.email}?`))
                                e.preventDefault();
                            }}
                          >
                            {hidden}
                            <input type="hidden" name="op" value="delete" />
                            <button
                              type="submit"
                              className={`${iconBtn} hover:text-red-600`}
                              title="Delete invitation"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </form>
                        </>
                      ) : null}
                      {u.status === 'active' ? (
                        <form action={action}>
                          {hidden}
                          <input type="hidden" name="op" value="reset" />
                          <button
                            type="submit"
                            className={iconBtn}
                            title="Send a password reset link"
                          >
                            <KeyRound className="h-4 w-4" />
                          </button>
                        </form>
                      ) : null}
                      {u.id !== meId && u.status !== 'invited' ? (
                        <form
                          action={action}
                          onSubmit={(e) => {
                            if (
                              u.status === 'active' &&
                              !confirm(`Disable ${u.email}? They are signed out immediately.`)
                            )
                              e.preventDefault();
                          }}
                        >
                          {hidden}
                          <input
                            type="hidden"
                            name="op"
                            value={u.status === 'disabled' ? 'enable' : 'disable'}
                          />
                          <button
                            type="submit"
                            className={`${iconBtn} ${u.status === 'disabled' ? '' : 'hover:text-red-600'}`}
                            title={u.status === 'disabled' ? 'Enable' : 'Disable'}
                          >
                            {u.status === 'disabled' ? (
                              <UserCheck className="h-4 w-4" />
                            ) : (
                              <UserX className="h-4 w-4" />
                            )}
                          </button>
                        </form>
                      ) : null}
                    </div>
                  </Td>
                </Tr>
              );
            })
          ) : (
            <EmptyRow cols={5}>No users.</EmptyRow>
          )}
        </tbody>
      </Table>
    </div>
  );
}
