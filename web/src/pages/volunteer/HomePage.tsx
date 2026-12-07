import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import L from 'leaflet';
import { useSession } from '@/auth/session';
import 'leaflet/dist/leaflet.css';
import { StatusBadge, SkillChip } from '@/components/domain';
import { SampleDataNote } from '@/components/SampleDataNote';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import type { Dict } from '@/i18n/dictionaries';
import { useLang } from '@/i18n/use-lang';
import { ApiError, apiFetch } from '@/lib/api';
import { volunteers } from '@/sample/data';
import { VolunteerShell } from '@/shells/VolunteerShell';

// Location sharing and availability are still sample (PRD F2); only the offer is live (F10).
const me = volunteers[0]!;

const SKILL_KEY = {
  first_aid: 'skillFirstAid',
  swimming: 'skillSwimming',
  boat_handling: 'skillBoat',
  heavy_lifting: 'skillLifting',
  driving: 'skillDriving',
  local_language: 'skillLanguage',
} as const satisfies Record<string, keyof Dict>;

// GET /api/me/assignment. PRD AC14/AC18: never the citizen's phone, name or description;
// the exact location only once accepted.
interface Assignment {
  id: string;
  status: 'offered' | 'accepted' | 'declined' | 'completed' | 'withdrawn';
  request: {
    ref: string;
    hazard: 'flood' | 'landslide';
    trapped: number | null;
    injured: number | null;
    km: number | null;
    location: { lat: number; lon: number } | null;
  };
  requiredSkills: { skill: keyof typeof SKILL_KEY; verified: boolean }[];
}

const pin = L.divIcon({
  className: '',
  iconSize: [28, 28],
  iconAnchor: [14, 14],
  html: '<div style="width:28px;height:28px;border-radius:9999px;background:var(--destructive);color:#fff;display:grid;place-items:center;font:600 12px system-ui;border:2px solid #fff;box-shadow:0 0 0 1px var(--foreground)">!</div>',
});

function SiteMap({ lat, lon, label }: { lat: number; lon: number; label: string }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!el.current) return;
    const m = L.map(el.current, { scrollWheelZoom: false }).setView([lat, lon], 15);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(m);
    L.marker([lat, lon], { icon: pin, title: label }).addTo(m);
    return () => {
      m.remove();
    };
  }, [lat, lon, label]);
  return <div ref={el} role="img" aria-label={label} className="h-56 w-full rounded-md border" />;
}

/** Volunteer home: location banner and availability (sample), and the live offer (PRD F10). */
export function HomePage() {
  const [, , t] = useLang();
  const qc = useQueryClient();
  const name = useSession().user?.name;
  const [asked, setAsked] = useState(true);
  const [sharing, setSharing] = useState(false);
  const [sharedNow, setSharedNow] = useState(false);
  const [available, setAvailable] = useState(true);

  const q = useQuery({
    queryKey: ['my-assignment'],
    queryFn: () => apiFetch<{ assignment: Assignment | null }>('/api/me/assignment'),
    refetchInterval: 5000,
  });
  const act = useMutation({
    mutationFn: (action: 'accept' | 'decline' | 'complete') =>
      apiFetch<undefined>(`/api/assignments/${a!.id}/${action}`, { method: 'POST', body: '{}' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['my-assignment'] }),
  });
  const a = q.data?.assignment ?? null;

  function share() {
    setSharing(true);
    navigator.geolocation.getCurrentPosition(
      () => {
        setAsked(false);
        setSharing(false);
        setSharedNow(true);
      },
      () => setSharing(false),
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }

  const where = a && (
    <p className="text-base font-medium">
      {t[a.request.hazard]} · {a.request.ref}
      {a.request.km !== null && (
        <span className="text-muted-foreground font-normal tabular-nums">
          {' '}
          · {a.request.km.toFixed(1)} km {t.offerAway}
        </span>
      )}
    </p>
  );
  const failed = act.error && (
    <p role="alert" className="text-destructive text-sm">
      {act.error instanceof ApiError && act.error.status === 409
        ? act.error.message
        : t.actionFailed}
    </p>
  );

  return (
    <VolunteerShell title={t.home}>
      <div>
        <h1 className="text-2xl font-semibold">{name}</h1>
        <p className="text-muted-foreground text-sm tabular-nums">
          {t.locationAge}: {sharedNow ? t.justNow : `${String(me.locationAgeMin)} ${t.minAgo}`}
        </p>
      </div>
      <SampleDataNote text={t.sampleLocationNote} />

      {asked ? (
        <Alert>
          <AlertTitle>{t.bannerTitle}</AlertTitle>
          <AlertDescription className="space-y-3">
            <p>{t.bannerBody}</p>
            <Button size="lg" onClick={share} disabled={sharing}>
              {t.shareLocation}
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <p role="status" className="text-sm text-green-700">
          ✓ {t.sharedOk}
        </p>
      )}

      <div className="flex items-center justify-between gap-4 rounded-lg border p-4">
        <div>
          <label htmlFor="avail" className="text-base font-semibold">
            {available ? t.available : t.unavailable}
          </label>
          <p className="text-muted-foreground text-sm">
            {available ? t.availableHint : t.unavailableHint}
          </p>
        </div>
        <Switch
          id="avail"
          checked={available}
          onCheckedChange={setAvailable}
          disabled={a?.status === 'accepted'}
          className="scale-125"
        />
      </div>

      <section aria-live="polite">
        {q.isPending ? (
          <p className="text-muted-foreground">{t.loading}</p>
        ) : q.isError && !a ? (
          <Alert variant="destructive">
            <AlertTitle>{t.cannotReach}</AlertTitle>
            <AlertDescription>{t.checkConnection}</AlertDescription>
          </Alert>
        ) : a?.status === 'offered' ? (
          <div className="space-y-4 rounded-lg border-2 border-amber-800 p-4">
            <h2 className="text-lg font-semibold">{t.offerTitle}</h2>
            <div>
              {where}
              <p className="text-muted-foreground tabular-nums">
                {t.trapped}: {a.request.trapped ?? '–'} · {t.injured}: {a.request.injured ?? '–'}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground mb-1 text-sm">{t.offerNeeds}</p>
              <div className="flex flex-wrap gap-1">
                {a.requiredSkills.map((s) => (
                  <SkillChip
                    key={s.skill}
                    skill={t[SKILL_KEY[s.skill]]}
                    verified={s.verified}
                    stateText={`(${s.verified ? t.verified : t.unverifiedLabel})`}
                  />
                ))}
              </div>
            </div>
            {failed}
            <div className="grid grid-cols-2 gap-2">
              <Button
                size="lg"
                variant="outline"
                disabled={act.isPending}
                onClick={() => act.mutate('decline')}
              >
                {t.decline}
              </Button>
              <Button size="lg" disabled={act.isPending} onClick={() => act.mutate('accept')}>
                {t.accept}
              </Button>
            </div>
          </div>
        ) : a?.status === 'accepted' || a?.status === 'completed' ? (
          <div className="space-y-4 rounded-lg border p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">{t.assignment}</h2>
              <StatusBadge
                status={a.status === 'completed' ? 'Completed' : 'Accepted'}
                label={a.status === 'completed' ? t.statusCompleted : t.statusAccepted}
              />
            </div>
            <div>
              <p className="text-muted-foreground text-sm">{t.goTo}</p>
              {where}
            </div>
            {a.status === 'accepted' ? (
              <>
                <p>{t.accepted}</p>
                {a.request.location && (
                  <div className="space-y-1">
                    <SiteMap
                      lat={a.request.location.lat}
                      lon={a.request.location.lon}
                      label={`${t.siteMap} ${a.request.ref}`}
                    />
                    <p className="text-muted-foreground text-sm tabular-nums">
                      {a.request.location.lat.toFixed(5)}, {a.request.location.lon.toFixed(5)} ·{' '}
                      <a
                        className="text-primary underline"
                        target="_blank"
                        rel="noreferrer"
                        href={`https://www.openstreetmap.org/?mlat=${String(a.request.location.lat)}&mlon=${String(a.request.location.lon)}#map=16/${String(a.request.location.lat)}/${String(a.request.location.lon)}`}
                      >
                        {t.openInMaps}
                      </a>
                    </p>
                  </div>
                )}
                {failed}
                <Button
                  size="lg"
                  className="w-full"
                  disabled={act.isPending}
                  onClick={() => act.mutate('complete')}
                >
                  {t.markDone}
                </Button>
              </>
            ) : (
              <p className="text-green-700">✓ {t.completed}</p>
            )}
          </div>
        ) : (
          <p className="text-muted-foreground rounded-lg border border-dashed p-4">
            {a?.status === 'declined' && `${t.declined} `}
            {a?.status === 'withdrawn' && `${t.offerWithdrawn} `}
            {t.noOffers}
          </p>
        )}
      </section>
    </VolunteerShell>
  );
}
