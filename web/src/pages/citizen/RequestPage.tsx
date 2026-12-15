import { lazy, Suspense, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, Map, MapPin, Mountain, Waves } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, apiFetch } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { Dict } from '@/i18n/dictionaries';
import { useLang } from '@/i18n/use-lang';
import { MotionHeading } from '@/components/MotionHeading';
import { useSmoothScroll } from '@/lib/smooth-scroll';
import { CitizenShell } from '@/shells/CitizenShell';

// accuracy is only known for a GPS fix; a pin dropped on the map has none.
type Coords = { lat: number; lon: number; accuracy?: number };

// Leaflet is a large download, so it loads only once a citizen opens the map.
const MapPicker = lazy(() => import('./MapPicker').then((m) => ({ default: m.MapPicker })));
type Errors = Partial<Record<'location' | 'hazard' | 'phone', keyof Dict>>;

const flagKeys = ['children', 'elderly', 'injuredFlag', 'disability'] as const;

/** The citizen rescue request form (PRD F1). Submit posts to /api/requests. */
export function RequestPage() {
  const [, , t] = useLang();
  useSmoothScroll();

  const [coords, setCoords] = useState<Coords | null>(null);
  const [locState, setLocState] = useState<'idle' | 'busy' | 'denied'>('idle');
  const [mapOpen, setMapOpen] = useState(false);
  const [hazard, setHazard] = useState<'flood' | 'landslide' | ''>('');
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [counts, setCounts] = useState({ affected: '', trapped: '', injured: '' });
  const [flags, setFlags] = useState<string[]>([]);
  const [details, setDetails] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [submitted, setSubmitted] = useState(false);
  const [refId, setRefId] = useState<string | null>(null);
  const [sendError, setSendError] = useState<keyof Dict | null>(null);

  const send = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiFetch<{ ref: string }>('/api/requests', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: ({ ref }) => setRefId(ref),
    onError: (e) => {
      const fields = e instanceof ApiError ? e.fields : undefined;
      if (fields?.lat ?? fields?.lon) setErrors((cur) => ({ ...cur, location: 'locationMissing' }));
      if (fields?.hazard) setErrors((cur) => ({ ...cur, hazard: 'hazardMissing' }));
      if (fields?.phone) setErrors((cur) => ({ ...cur, phone: 'phoneBad' }));
      setSendError(
        e instanceof ApiError && e.status === 429
          ? 'rateLimited'
          : (fields?.affected ?? fields?.trapped ?? fields?.injured)
            ? 'countsBad'
            : 'sendFailed',
      );
    },
  });

  const locRef = useRef<HTMLButtonElement>(null);
  const hazardRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);

  function validate(next = { coords, hazard, phone }): Errors {
    const e: Errors = {};
    if (!next.coords) e.location = 'locationMissing';
    if (!next.hazard) e.hazard = 'hazardMissing';
    if (!/^[6-9]\d{9}$/.test(next.phone.replace(/\s/g, ''))) e.phone = 'phoneBad';
    return e;
  }

  // docs/DESIGN.md -> Forms: validate on submit, then re-validate as the user edits.
  function recheck(next: Partial<{ coords: Coords | null; hazard: typeof hazard; phone: string }>) {
    if (submitted) setErrors(validate({ coords, hazard, phone, ...next }));
  }

  function locate() {
    setLocState('busy');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const c = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          accuracy: Math.round(pos.coords.accuracy),
        };
        setCoords(c);
        setLocState('idle');
        recheck({ coords: c });
      },
      () => {
        setLocState('denied');
        setMapOpen(true);
      },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }

  function submit(ev: React.FormEvent) {
    ev.preventDefault();
    setSubmitted(true);
    const e = validate();
    setErrors(e);
    if (e.location) locRef.current?.focus();
    else if (e.hazard) hazardRef.current?.focus();
    else if (e.phone) phoneRef.current?.focus();
    else if (coords) {
      setSendError(null);
      // Blank counts are left out; the server scores a blank as 0 (PRD F5).
      const count = (v: string) => (v.trim() === '' ? undefined : Number(v));
      send.mutate({
        lat: coords.lat,
        lon: coords.lon,
        hazard,
        phone,
        contactName: name.trim() || undefined,
        affected: count(counts.affected),
        trapped: count(counts.trapped),
        injured: count(counts.injured),
        flags: flags.map((f) => (f === 'injuredFlag' ? 'injured' : f)),
        description: details.trim() || undefined,
      });
    }
  }

  if (refId) {
    return (
      <CitizenShell title={t.appTitle}>
        <section
          aria-live="polite"
          className="bg-background space-y-6 rounded-lg border p-4 sm:p-6"
        >
          <div className="space-y-1">
            <p className="text-success flex items-center gap-2 text-sm font-semibold">
              <CircleCheck aria-hidden="true" className="size-5" />
              {t.sentTitle}
            </p>
            <h1 className="text-2xl font-semibold">{t.sentRef}</h1>
          </div>
          <p className="border-primary bg-background rounded-lg border-2 py-5 text-center text-4xl font-semibold tracking-widest tabular-nums">
            {refId}
          </p>
          <p className="text-muted-foreground">{t.sentKeep}</p>
          <div>
            <h2 className="mb-3 text-lg font-semibold">{t.nextTitle}</h2>
            <ol className="space-y-3">
              {[t.next1, t.next2, `${t.next3} ${phone}.`].map((line, i) => (
                <li key={line} className="flex gap-3">
                  <span className="bg-primary text-primary-foreground grid size-6 shrink-0 place-items-center rounded-full text-sm tabular-nums">
                    {i + 1}
                  </span>
                  <span>{line}</span>
                </li>
              ))}
            </ol>
          </div>
          <Button size="lg" variant="outline" onClick={() => setRefId(null)} className="w-full">
            {t.sentAgain}
          </Button>
        </section>
      </CitizenShell>
    );
  }

  const errText = (id: keyof Errors) =>
    errors[id] && (
      <p
        id={`${id}-error`}
        className="text-destructive flex items-start gap-1.5 text-sm font-medium"
      >
        <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        {t[errors[id]!]}
      </p>
    );

  return (
    <CitizenShell title={t.appTitle} wide>
      <div className="grid gap-6 lg:grid-cols-5 lg:gap-10">
        <div className="lg:col-span-2">
          <div
            data-reveal
            className="bg-chrome text-chrome-foreground space-y-5 rounded-lg p-6 lg:sticky lg:top-6"
          >
            <MotionHeading
              text={t.appTitle}
              className="text-3xl leading-tight font-semibold tracking-tight"
            />
            <p className="text-chrome-muted">{t.appIntro}</p>
            <div className="space-y-3 border-t border-white/20 pt-5">
              <h2 className="text-sm font-semibold">{t.nextTitle}</h2>
              <ol className="text-chrome-muted space-y-3 text-sm">
                {[t.next1, t.next2].map((line, i) => (
                  <li key={line} className="flex gap-3">
                    <span
                      aria-hidden="true"
                      className="bg-brand text-chrome grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold tabular-nums"
                    >
                      {i + 1}
                    </span>
                    <span>{line}</span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </div>

        <form
          noValidate
          onSubmit={submit}
          data-reveal
          className="bg-background space-y-6 rounded-lg border p-4 sm:p-6 lg:col-span-3"
        >
          <fieldset className="space-y-2">
            <legend className="mb-2 text-base font-semibold">{t.location}</legend>
            <Button
              ref={locRef}
              type="button"
              size="lg"
              onClick={locate}
              disabled={locState === 'busy'}
              aria-describedby={errors.location ? 'location-error' : undefined}
              className="w-full"
            >
              <MapPin aria-hidden="true" />
              {locState === 'busy' ? t.locating : t.useLocation}
            </Button>
            <Button
              type="button"
              size="lg"
              variant="outline"
              onClick={() => setMapOpen((open) => !open)}
              aria-expanded={mapOpen}
              aria-controls="location-map"
              className="w-full"
            >
              <Map aria-hidden="true" />
              {mapOpen ? t.hideMap : t.chooseOnMap}
            </Button>
            {mapOpen && (
              <div id="location-map" className="space-y-2">
                <p className="text-muted-foreground text-sm">{t.mapHelp}</p>
                <Suspense fallback={<div className="bg-muted h-72 rounded-md border" />}>
                  <MapPicker
                    start={coords}
                    label={t.mapLabel}
                    centreLabel={t.useMapCentre}
                    onPick={(lat, lon) => {
                      const c = { lat, lon };
                      setCoords(c);
                      setLocState('idle');
                      recheck({ coords: c });
                    }}
                  />
                </Suspense>
              </div>
            )}
            {coords && (
              <p className="text-success flex items-center gap-1.5 text-sm font-medium tabular-nums">
                <CircleCheck aria-hidden="true" className="size-4 shrink-0" />
                {t.locationSet}: {coords.lat.toFixed(5)}, {coords.lon.toFixed(5)}
                {coords.accuracy !== undefined && ` (±${coords.accuracy} m)`}
              </p>
            )}
            {locState === 'denied' && (
              <Alert variant="destructive">
                <AlertDescription>{t.locationDenied}</AlertDescription>
              </Alert>
            )}
            {errText('location')}
          </fieldset>

          <fieldset
            aria-describedby={errors.hazard ? 'hazard-error' : undefined}
            className="space-y-2"
          >
            <legend className="mb-2 text-base font-semibold">{t.hazard}</legend>
            <div className="grid grid-cols-2 gap-2">
              {(['flood', 'landslide'] as const).map((h, i) => (
                <label
                  key={h}
                  className={cn(
                    'has-focus-visible:ring-ring hover:bg-muted border-input relative flex min-h-24 cursor-pointer flex-col items-center justify-center gap-2 rounded-md border px-3 py-3 text-base transition-colors has-focus-visible:ring-2',
                    hazard === h && 'border-primary bg-accent ring-primary font-semibold ring-1',
                  )}
                >
                  <input
                    ref={i === 0 ? hazardRef : undefined}
                    type="radio"
                    name="hazard"
                    value={h}
                    checked={hazard === h}
                    onChange={() => {
                      setHazard(h);
                      recheck({ hazard: h });
                    }}
                    className="sr-only"
                  />
                  {h === 'flood' ? (
                    <Waves aria-hidden="true" className="text-primary size-7" />
                  ) : (
                    <Mountain aria-hidden="true" className="text-primary size-7" />
                  )}
                  {t[h]}
                  {hazard === h && (
                    <CircleCheck
                      aria-hidden="true"
                      className="text-primary absolute top-2 right-2 size-4"
                    />
                  )}
                </label>
              ))}
            </div>
            {errText('hazard')}
          </fieldset>

          <div className="space-y-2">
            <Label htmlFor="phone" className="text-base">
              {t.phone}
            </Label>
            <Input
              ref={phoneRef}
              id="phone"
              type="tel"
              inputMode="numeric"
              autoComplete="tel-national"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                recheck({ phone: e.target.value });
              }}
              aria-invalid={errors.phone ? true : undefined}
              aria-describedby={errors.phone ? 'phone-hint phone-error' : 'phone-hint'}
              className="h-11 text-base"
            />
            <p id="phone-hint" className="text-muted-foreground text-sm">
              {t.phoneHint}
            </p>
            {errText('phone')}
          </div>

          <div className="space-y-2">
            <Label htmlFor="name" className="text-base">
              {t.name} <span className="text-muted-foreground font-normal">{t.optional}</span>
            </Label>
            <Input
              id="name"
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="h-11 text-base"
            />
          </div>

          <fieldset>
            <legend className="mb-2 text-base font-semibold">
              {t.counts} <span className="text-muted-foreground font-normal">{t.optional}</span>
            </legend>
            <div className="grid grid-cols-3 gap-3">
              {(['affected', 'trapped', 'injured'] as const).map((k) => (
                <div key={k} className="space-y-1">
                  <Label htmlFor={k} className="text-muted-foreground text-sm font-normal">
                    {t[k]}
                  </Label>
                  <Input
                    id={k}
                    type="number"
                    inputMode="numeric"
                    min={0}
                    value={counts[k]}
                    onChange={(e) => setCounts({ ...counts, [k]: e.target.value })}
                    className="h-11 text-base tabular-nums"
                  />
                </div>
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend className="mb-2 text-base font-semibold">
              {t.vulnerable} <span className="text-muted-foreground font-normal">{t.optional}</span>
            </legend>
            <div className="grid grid-cols-2 gap-x-4">
              {flagKeys.map((k) => (
                <div key={k} className="flex min-h-11 items-center gap-2">
                  <Checkbox
                    id={k}
                    checked={flags.includes(k)}
                    onCheckedChange={(v) =>
                      setFlags((cur) => (v === true ? [...cur, k] : cur.filter((f) => f !== k)))
                    }
                  />
                  <Label htmlFor={k} className="text-base font-normal">
                    {t[k]}
                  </Label>
                </div>
              ))}
            </div>
          </fieldset>

          <div className="space-y-2">
            <Label htmlFor="details" className="text-base">
              {t.details} <span className="text-muted-foreground font-normal">{t.optional}</span>
            </Label>
            <Textarea
              id="details"
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              className="text-base"
            />
          </div>

          <div aria-live="polite">
            {sendError && (
              <Alert variant="destructive">
                <AlertDescription>{t[sendError]}</AlertDescription>
              </Alert>
            )}
          </div>
          <div className="bg-background sticky bottom-0 -mx-4 border-t px-4 py-3 sm:-mx-6 sm:px-6 lg:static lg:mx-0 lg:border-0 lg:p-0">
            <Button type="submit" size="lg" disabled={send.isPending} className="w-full">
              {send.isPending ? t.sending : t.submit}
            </Button>
          </div>
        </form>
      </div>
    </CitizenShell>
  );
}
