import { registerBuiltinGeometry } from '@observatory/map-viewer/viewer/geometry';
import { locale } from '../i18n';
import { assetHref } from '../site-links';

const finlandAdministrativeTitle = { en: 'Finland (administrative area)', fi: 'Suomi (hallinnollinen alue)', sv: 'Finland (administrativt område)' };

/** Registers the demo's builtin geometries, referenced in viewer layers as `builtin(<name>)`. */
export function registerBuiltinGeometries() {
  registerBuiltinGeometry('finland_administrative', {
    title: finlandAdministrativeTitle[locale],
    href: new URL(assetHref('country-borders.geojson'), window.location.href).href,
    async load() {
      const response = await fetch(assetHref('country-borders.geojson'));
      if (!response.ok) throw new Error(`HTTP ${response.status} loading Finland administrative area`);
      return response.json();
    },
  });
}
