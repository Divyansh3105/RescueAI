import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

const pin = L.divIcon({
  className: '',
  iconSize: [28, 28],
  iconAnchor: [14, 14],
  html: '<div style="width:28px;height:28px;border-radius:9999px;background:var(--destructive);color:#fff;display:grid;place-items:center;font:600 12px system-ui;border:2px solid #fff;box-shadow:0 0 0 1px var(--foreground)">!</div>',
});

export function SiteMap({ lat, lon, label }: { lat: number; lon: number; label: string }) {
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
