import { useCallback, useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Button } from '@/components/ui/button';

// Loaded lazily by RequestPage, only once a citizen opens the map (PRD F1, docs/DESIGN.md -> Forms).
const UTTARAKHAND: L.LatLngTuple = [30.1, 79.0];

// A ringed dot, so the pin is a shape and not only a color (docs/DESIGN.md -> Visual Direction).
const pinIcon = L.divIcon({
  className: '',
  iconSize: [32, 32],
  iconAnchor: [16, 16],
  html: '<div style="width:32px;height:32px;border-radius:9999px;background:#fff;border:3px solid var(--destructive);display:grid;place-items:center"><div style="width:10px;height:10px;border-radius:9999px;background:var(--destructive)"></div></div>',
});

/**
 * Tap the map to set the request location; tap again to move the pin. Keyboard users pan with the arrow
 * keys and press the button to take the centre of the map, so the map is never the only way in.
 */
export function MapPicker({
  start,
  label,
  centreLabel,
  onPick,
}: {
  start: { lat: number; lon: number } | null;
  label: string;
  centreLabel: string;
  onPick: (lat: number, lon: number) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const pin = useRef<L.Marker | null>(null);
  const pick = useRef(onPick);
  const first = useRef(start);

  useEffect(() => {
    pick.current = onPick;
  });

  const place = useCallback((ll: L.LatLng, notify = true) => {
    const m = map.current;
    if (!m) return;
    // Not interactive, so a tap on the pin still reaches the map and simply moves it.
    if (pin.current) pin.current.setLatLng(ll);
    else
      pin.current = L.marker(ll, { icon: pinIcon, interactive: false, keyboard: false }).addTo(m);
    if (notify) pick.current(ll.lat, ll.lng);
  }, []);

  useEffect(() => {
    if (!el.current) return;
    const s = first.current;
    const m = L.map(el.current).setView(s ? [s.lat, s.lon] : UTTARAKHAND, s ? 15 : 8);
    map.current = m;
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(m);
    m.on('click', (e) => place(e.latlng));
    if (s) place(L.latLng(s.lat, s.lon), false);
    return () => {
      m.remove();
      map.current = null;
      pin.current = null;
    };
  }, [place]);

  return (
    <div className="space-y-2">
      <div
        ref={el}
        role="group"
        aria-label={label}
        className="h-72 w-full rounded-md border border-slate-500"
      />
      <Button
        type="button"
        variant="outline"
        className="w-full"
        onClick={() => map.current && place(map.current.getCenter())}
      >
        {centreLabel}
      </Button>
    </div>
  );
}
