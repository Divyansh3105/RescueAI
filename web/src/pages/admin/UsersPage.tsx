import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ApiError, apiFetch } from '@/lib/api';
import { CommanderShell } from '@/shells/CommanderShell';

interface User {
  id: string;
  name: string;
  role: string;
  active: boolean;
}

const roles: Record<string, string> = {
  volunteer: 'Volunteer',
  onsite_commander: 'On-site commander',
  office_commander: 'Office commander',
  admin: 'Admin',
};

const messageOf = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong.');

/** Admin password reset (PRD AC25, D-051). GET /api/admin/users, POST .../reset-password. */
export function UsersPage() {
  const [query, setQuery] = useState('');
  const [reset, setReset] = useState<{ name: string; temp: string } | null>(null);
  const [error, setError] = useState('');
  const users = useQuery({
    queryKey: ['users'],
    queryFn: () => apiFetch<{ users: User[] }>('/api/admin/users').then((r) => r.users),
  });
  const doReset = useMutation({
    mutationFn: (u: User) =>
      apiFetch<{ temporaryPassword: string }>(`/api/admin/users/${u.id}/reset-password`, {
        method: 'POST',
      }),
    onSuccess: (r, u) => {
      setError('');
      setReset({ name: u.name, temp: r.temporaryPassword });
    },
    onError: (e) => {
      setReset(null);
      setError(messageOf(e));
    },
  });
  const q = query.trim().toLowerCase();
  const rows = (users.data ?? []).filter((a) => !q || a.name.toLowerCase().includes(q));

  return (
    <CommanderShell
      title="Users"
      description="Reset a forgotten password. The temporary password is shown once."
    >
      <div className="max-w-4xl space-y-4 px-4 pb-6 lg:px-6">
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {users.error && (
          <p role="alert" className="text-destructive">
            {messageOf(users.error)}
          </p>
        )}
        {reset && (
          <Alert>
            <AlertTitle>Temporary password for {reset.name}</AlertTitle>
            <AlertDescription className="space-y-2">
              <p className="font-mono text-lg tracking-wider">{reset.temp}</p>
              <p>
                This password is shown only once. Read it to the user now; they should change it
                after signing in.
              </p>
              <Button variant="outline" onClick={() => setReset(null)}>
                Done
              </Button>
            </AlertDescription>
          </Alert>
        )}
        <div className="max-w-sm space-y-1">
          <Label htmlFor="user-search">Search by name</Label>
          <Input id="user-search" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="rounded-lg border">
          <Table>
            <TableHeader className="bg-muted">
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Role</TableHead>
                <TableHead className="text-right">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.isPending && (
                <TableRow>
                  <TableCell colSpan={3} className="text-muted-foreground">
                    Loading users…
                  </TableCell>
                </TableRow>
              )}
              {users.data && rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={3} className="text-muted-foreground">
                    No users match.
                  </TableCell>
                </TableRow>
              )}
              {rows.map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="font-medium">{a.name}</TableCell>
                  <TableCell>
                    {roles[a.role] ?? a.role}
                    {!a.active && <span className="text-muted-foreground"> (deactivated)</span>}
                  </TableCell>
                  <TableCell className="text-right">
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button variant="outline" size="sm">
                          Reset password
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Reset {a.name}’s password?</AlertDialogTitle>
                          <AlertDialogDescription>
                            Their current password stops working and they are signed out everywhere.
                            A temporary password is shown once. This is recorded in the audit log.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Cancel</AlertDialogCancel>
                          <AlertDialogAction onClick={() => doReset.mutate(a)}>
                            Reset password
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
    </CommanderShell>
  );
}
