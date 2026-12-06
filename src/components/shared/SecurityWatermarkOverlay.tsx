import { useMemo } from 'react';

interface SecurityWatermarkOverlayProps {
  visible: boolean;
  actorName: string;
  actorIdentity: string;
  classification?: string;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatStamp(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

export function SecurityWatermarkOverlay({
  visible,
  actorName,
  actorIdentity,
  classification = '内部受控 · 严禁外传',
}: SecurityWatermarkOverlayProps) {
  const stamp = useMemo(() => formatStamp(), [visible, actorName, actorIdentity, classification]);

  const bgImage = useMemo(() => {
    if (!visible) return null;
    const line1 = escapeXml(`${actorName || '受控用户'} · ${actorIdentity || 'HAFlow'}`);
    const line2 = escapeXml(`${stamp} · ${classification}`);
    const svg = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="380" height="220" viewBox="0 0 380 220">`,
      `<g transform="translate(190 110) rotate(-22)" fill="#0D306F" fill-opacity="0.065" font-family="system-ui,-apple-system,sans-serif" text-anchor="middle">`,
      `<text x="0" y="-6" font-size="13" font-weight="600" letter-spacing="0.4">${line1}</text>`,
      `<text x="0" y="14" font-size="11" font-weight="500" letter-spacing="0.3">${line2}</text>`,
      `</g>`,
      `</svg>`,
    ].join('');
    return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
  }, [visible, actorName, actorIdentity, stamp, classification]);

  if (!visible || !bgImage) return null;

  return (
    <div
      aria-hidden="true"
      data-testid="security-watermark-overlay"
      className="pointer-events-none select-none fixed inset-0 z-30 overflow-hidden"
      style={{
        backgroundImage: bgImage,
        backgroundRepeat: 'repeat',
      }}
    />
  );
}
