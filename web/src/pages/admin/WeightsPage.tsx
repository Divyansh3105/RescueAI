import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, apiFetch } from '@/lib/api';
import { cn } from '@/lib/utils';
import { CommanderShell } from '@/shells/CommanderShell';
import { freshnessOk, groupSum, sumsToOne, teamWeightsOk } from './weights';

type Key = 'w1' | 'w2' | 'w3' | 'w4' | 'alpha' | 'beta' | 'gamma';

// GET / PUT /api/admin/weights (Admin only; PRD F7, AC10).
interface Weights extends Record<Key, number> {
  freshnessMinutes: number;
}

const groups: { title: string; hint: string; fields: [Key, string][] }[] = [
  {
    title: 'Responder score S(v, r)',
    hint: 'How volunteers and teams are ranked for a request.',
    fields: [
      ['w1', 'w1 · Skill match'],
      ['w2', 'w2 · Proximity'],
      ['w3', 'w3 · Freshness'],
      ['w4', 'w4 · Reliability'],
    ],
  },
  {
    title: 'Request priority P(r)',
    hint: 'How the queue is ordered.',
    fields: [
      ['alpha', 'α · Severity'],
      ['beta', 'β · Vulnerability'],
      ['gamma', 'γ · Waiting time'],
    ],
  },
];

const round = (n: number) => String(Math.round(n * 1000) / 1000);

/** Scoring weights, editable without a redeploy (PRD F7, AC10). */
export function WeightsPage() {
  const q = useQuery({
    queryKey: ['weights'],
    queryFn: () => apiFetch<{ weights: Weights }>('/api/admin/weights').then((r) => r.weights),
  });
  return (
    <CommanderShell
      title="Weights"
      description="Each group must add up to 1.00. Changes apply to the next ranking."
    >
      {q.isPending ? (
        <p className="text-muted-foreground px-4 lg:px-6">Loading weights…</p>
      ) : q.error ? (
        <p role="alert" className="px-4 text-destructive lg:px-6">
          {q.error instanceof ApiError ? q.error.message : 'Could not load the weights.'}
        </p>
      ) : (
        <WeightsForm initial={q.data} />
      )}
    </CommanderShell>
  );
}

function WeightsForm({ initial }: { initial: Weights }) {
  const qc = useQueryClient();
  const [values, setValues] = useState<Record<Key, string>>(() => {
    const all = groups.flatMap((g) => g.fields.map(([k]) => k));
    return Object.fromEntries(all.map((k) => [k, round(initial[k])])) as Record<Key, string>;
  });
  const [freshness, setFreshness] = useState(String(initial.freshnessMinutes));
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    mutationFn: (body: Weights) =>
      apiFetch<{ weights: Weights }>('/api/admin/weights', {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    onSuccess: ({ weights }) => {
      qc.setQueryData(['weights'], weights);
      setSaved(true);
    },
  });
  const edited = () => {
    setSaved(false);
    save.reset();
  };

  const nums = (g: (typeof groups)[number]) => g.fields.map(([k]) => Number(values[k]));
  const teamOk = teamWeightsOk(Number(values.w1), Number(values.w2));
  const freshOk = freshnessOk(Number(freshness));
  const valid = groups.every((g) => sumsToOne(nums(g))) && teamOk && freshOk;
  const saveError =
    save.error instanceof ApiError
      ? (Object.values(save.error.fields ?? {})[0] ?? save.error.message)
      : save.error
        ? 'Something went wrong. Try again.'
        : null;

  return (
    <form
      noValidate
      className="max-w-2xl space-y-6 px-4 pb-6 lg:px-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        const n = (k: Key) => Number(values[k]);
        save.mutate({
          w1: n('w1'),
          w2: n('w2'),
          w3: n('w3'),
          w4: n('w4'),
          alpha: n('alpha'),
          beta: n('beta'),
          gamma: n('gamma'),
          freshnessMinutes: Number(freshness),
        });
      }}
    >
      {groups.map((g) => {
        const sum = groupSum(nums(g));
        const ok = sumsToOne(nums(g));
        const sumId = `sum-${g.fields[0]![0]}`;
        return (
          <fieldset key={g.title} className="space-y-3 rounded-lg border p-4">
            <legend className="px-1 text-base font-semibold">{g.title}</legend>
            <p className="text-muted-foreground">{g.hint}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {g.fields.map(([k, label]) => (
                <div key={k} className="space-y-1">
                  <Label htmlFor={k}>{label}</Label>
                  <Input
                    id={k}
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min={0}
                    max={1}
                    value={values[k]}
                    aria-invalid={!ok}
                    aria-describedby={sumId}
                    onChange={(e) => {
                      edited();
                      setValues((c) => ({ ...c, [k]: e.target.value }));
                    }}
                    className="tabular-nums"
                  />
                </div>
              ))}
            </div>
            <p
              id={sumId}
              aria-live="polite"
              className={cn('tabular-nums', ok ? 'text-success' : 'text-destructive')}
            >
              Total {Number.isFinite(sum) ? sum.toFixed(3) : '—'}
              {ok
                ? ' ✓'
                : ' — each weight must be between 0 and 1, and the group must add up to 1.'}
            </p>
            {g.fields[0]![0] === 'w1' && !teamOk && (
              <p aria-live="polite" className="text-destructive">
                w1 and w2 cannot both be 0: the team score divides by w1 + w2.
              </p>
            )}
          </fieldset>
        );
      })}
      <fieldset className="space-y-3 rounded-lg border p-4">
        <legend className="px-1 text-base font-semibold">Freshness window</legend>
        <p className="text-muted-foreground">
          A volunteer location this many minutes old scores 0 for Freshness. Default 120 (2 hours).
        </p>
        <div className="max-w-48 space-y-1">
          <Label htmlFor="freshness">Minutes</Label>
          <Input
            id="freshness"
            type="number"
            inputMode="numeric"
            step="1"
            min={1}
            value={freshness}
            aria-invalid={!freshOk}
            aria-describedby={freshOk ? undefined : 'freshness-error'}
            onChange={(e) => {
              edited();
              setFreshness(e.target.value);
            }}
            className="tabular-nums"
          />
        </div>
        {!freshOk && (
          <p id="freshness-error" aria-live="polite" className="text-destructive">
            Enter a whole number of minutes, 1 or more.
          </p>
        )}
      </fieldset>
      {saved && (
        <Alert role="status">
          <AlertDescription>Weights saved. The next ranking uses them.</AlertDescription>
        </Alert>
      )}
      {saveError && (
        <Alert variant="destructive">
          <AlertDescription>{saveError}</AlertDescription>
        </Alert>
      )}
      <Button type="submit" disabled={!valid || save.isPending}>
        {save.isPending ? 'Saving…' : 'Save weights'}
      </Button>
    </form>
  );
}
