'use client';

import { Trash2 } from 'lucide-react';
import { useActionState } from 'react';
import { FormMessage, Label, SubmitButton } from '@/components/form';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { deleteRoleAction, saveRoleAction } from './actions';

type Role = {
  id: number;
  name: string;
  description: string;
  permissions: string[];
  system: boolean;
  users: number;
  isAdmin: boolean;
};

export function RoleCard({
  role,
  permissions,
}: {
  role: Role | null;
  permissions: { key: string; label: string; mine: boolean }[];
}) {
  const [state, action] = useActionState(saveRoleAction, undefined);
  const [delState, del] = useActionState(deleteRoleAction, undefined);
  const has = new Set(role?.permissions ?? []);
  return (
    <Card className={role ? '' : 'border-dashed'}>
      <CardHeader className="pb-4">
        <div className="flex items-center justify-between gap-2">
          <CardTitle>{role ? role.name : 'New role'}</CardTitle>
          <div className="flex items-center gap-2">
            {role?.system ? <Badge variant="secondary">Built-in</Badge> : null}
            {role ? (
              <Badge variant="outline">
                {role.users} user{role.users === 1 ? '' : 's'}
              </Badge>
            ) : null}
            {role && !role.system ? (
              <form
                action={del}
                onSubmit={(e) => {
                  if (!confirm(`Delete the ${role.name} role?`)) e.preventDefault();
                }}
              >
                <input type="hidden" name="id" value={role.id} />
                <button
                  type="submit"
                  title="Delete role"
                  className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-red-600"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </form>
            ) : null}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <form action={action} className="space-y-4">
          <input type="hidden" name="id" value={role?.id ?? ''} />
          {role?.isAdmin ? <input type="hidden" name="admin" value="1" /> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor={`name-${role?.id ?? 'new'}`}>Name</Label>
              <Input
                id={`name-${role?.id ?? 'new'}`}
                name="name"
                defaultValue={role?.name}
                readOnly={role?.system}
                required
              />
            </div>
            <div>
              <Label htmlFor={`desc-${role?.id ?? 'new'}`} optional>
                Description
              </Label>
              <Input
                id={`desc-${role?.id ?? 'new'}`}
                name="description"
                defaultValue={role?.description}
              />
            </div>
          </div>
          <fieldset>
            <legend className="mb-2 text-sm font-medium text-gray-700">Permissions</legend>
            {role?.isAdmin ? (
              <p className="text-sm text-gray-500">Admin always has every permission.</p>
            ) : (
              <div className="grid gap-1.5">
                {permissions.map((p) => (
                  <label
                    key={p.key}
                    className={`flex items-start gap-2 text-sm ${p.mine ? 'text-gray-700' : 'text-gray-400'}`}
                    title={p.mine ? undefined : "You can't grant a permission you don't have"}
                  >
                    <input
                      type="checkbox"
                      name="permissions"
                      value={p.key}
                      defaultChecked={has.has(p.key)}
                      disabled={!p.mine}
                      className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600"
                    />
                    <span>
                      {p.label} <span className="font-mono text-xs text-gray-400">{p.key}</span>
                    </span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          <FormMessage state={state} />
          <FormMessage state={delState} />
          <SubmitButton size="sm" pending="Saving…">
            {role ? 'Save' : 'Create role'}
          </SubmitButton>
        </form>
      </CardContent>
    </Card>
  );
}
