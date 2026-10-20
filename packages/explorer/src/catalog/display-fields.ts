import { escapeJsonPointerSegment, isRecord, isSTACLink, resolveSTACHref, type DataComponent } from '@observatory/data';
import { getSTACDocumentFieldSchemaInfo, getSTACDocumentPathSchemaInfo, lintSTACDocument, type STACFieldScope, type STACLintContext, type STACLintFinding,
  type STACSchemaInfo, type STACValuePathSegment } from '@observatory/data/metadata';
import observatorySchemaHref from '../../../data/src/schemas/observatory/schema.json?url&no-inline';
import { previewFinding } from './finding-preview';

export { escapeJsonPointerSegment, isRecord } from '@observatory/data';

export interface DisplayWarning { key: string; message: string; path: string }
export interface DisplayField {
  description?: string;
  /** Schema title and description of a key inside the value, by its path relative to the value; absent when the field is shown raw. */
  describe?: (path: readonly STACValuePathSegment[]) => STACSchemaInfo | undefined;
  /** Shown by the browser but not a key of the JSON document (e.g. the source URL), so it has no field name to show. */
  derived?: boolean;
  /** Lint findings whose path is this field or lies inside its value. */
  findings: readonly STACLintFinding[];
  href?: string;
  key: string;
  label: string;
  /** False when neither STAC core nor a declared, vendored extension defines the field. */
  standard: boolean;
  value: unknown;
  warnings: DisplayWarning[];
}
export interface DisplayAsset {
  fields: DisplayField[];
  /** Findings about the asset as a whole or about keys not shown as fields (href, roles, title). */
  findings: readonly STACLintFinding[];
  href?: string;
  key: string;
  roles: readonly string[];
  title?: string;
}

/** A lint finding or a schema-validation warning (`code: 'schema'`) in the shape the finding list renders. */
export type DisplayFinding = Omit<STACLintFinding, 'code'> & { code: string };

/** Context the tree knows about a document's position; `sourceHref` and validation warnings come from the component. */
export type LintPosition = Pick<STACLintContext, 'ancestorHrefs' | 'isRoot'>;

const lintCache = new WeakMap<DataComponent, Map<string, readonly STACLintFinding[]>>();

/** Lint findings for each occurrence of a loaded document. */
export function getLintFindings(component: DataComponent, position: LintPosition = {}): readonly STACLintFinding[] {
  const key = JSON.stringify([position.isRoot, position.ancestorHrefs]);
  const cache = lintCache.get(component) ?? new Map<string, readonly STACLintFinding[]>();
  let findings = cache.get(key);
  if (!findings) {
    // Typed components always know their type/version even when the raw copy was built without them.
    const doc = { ...component.stac.raw, type: component.type, stac_version: component.stac_version };
    findings = lintSTACDocument(doc, { ...position, sourceHref: component.href, validationWarnings: component.validationWarnings, schemas: component.context.schemas })
      .map(finding => previewFinding(finding, doc)).map(finding =>
      finding.code === 'non-standard-field' && ['/properties/in_situ:station_altitude', '/properties/in_situ:sensor_height_above_ground'].includes(finding.path)
        ? { ...finding, links: [{ title: 'Observatory schema (local copy, not a declaration URL)', href: observatorySchemaHref }, ...finding.links ?? []] }
        : finding);
    cache.set(key, findings);
    lintCache.set(component, cache);
  }
  return findings;
}

export function isUnderPointer(path: string, pointer: string): boolean {
  return path === pointer || path.startsWith(`${pointer}/`);
}

export function getComponentRecord(component: DataComponent): Readonly<Record<string, unknown>> {
  return component.stac.raw;
}

export function getString(record: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function getComponentDescription(component: DataComponent): string | undefined {
  const record = getComponentRecord(component);
  return getString(record.type === 'Feature' && isRecord(record.properties) ? record.properties : record, 'description');
}

export function browserHref(href: string, baseHref: string): string | undefined {
  const resolved = resolveSTACHref(href, baseHref);
  return resolved && ['http:', 'https:'].includes(new URL(resolved).protocol) ? resolved : undefined;
}

export function getComponentIconHref(component: DataComponent | null | undefined): string | undefined {
  const links = component?.stac.raw.links;
  if (!component || !Array.isArray(links)) return undefined;
  const icon = links.find(link => isSTACLink(link) && link.rel === 'icon');
  return icon ? browserHref(icon.href, component.href) : undefined;
}

export function toDisplayWarnings(warnings: readonly { message: string; path: string }[]): DisplayWarning[] {
  return warnings.map((warning, index) => ({ ...warning, key: `${warning.path}:${warning.message}:${index}` }));
}

export function getWarningsForPointer(component: DataComponent, pointer: string): DisplayWarning[] {
  return toDisplayWarnings(component.validationWarnings.filter(warning => isUnderPointer(warning.path, pointer)));
}

export function createDisplayFields(locale: string, getPosition: (component: DataComponent) => LintPosition = () => ({}), lintEnabled: () => boolean = () => true) {
  function toDisplayField(component: DataComponent, key: string, value: unknown, scope: STACFieldScope, pointer = `/${escapeJsonPointerSegment(key)}`): DisplayField {
    const warnings = getWarningsForPointer(component, pointer);
    const context = { type: component.type, stacVersion: component.stac_version, stacExtensions: component.stac.raw.stac_extensions, schemas: component.context.schemas };
    const info = getSTACDocumentFieldSchemaInfo(context, scope, key, locale);
    const findings = lintEnabled() ? getLintFindings(component, getPosition(component)).filter(finding => isUnderPointer(finding.path, pointer)) : [];
    // A field with a validation warning is shown raw, without schema help, even when it is defined.
    const helped = info.defined && warnings.length === 0;
    const describe = helped
      ? (path: readonly STACValuePathSegment[]) => getSTACDocumentPathSchemaInfo(context, scope, [key, ...path], locale, value)
      : undefined;
    return { key, label: helped && info.title ? info.title : key, description: helped ? info.description : undefined, describe, standard: info.defined, findings, value, warnings };
  }

  function toDisplayFields(component: DataComponent, record: Readonly<Record<string, unknown>>, scope: STACFieldScope, skipKeys: readonly string[] = [], prefix = ''): DisplayField[] {
    return Object.entries(record).filter(([key, value]) => !skipKeys.includes(key) && value !== undefined)
      .map(([key, value]) => toDisplayField(component, key, value, scope, `${prefix}/${escapeJsonPointerSegment(key)}`))
      .sort((left, right) => left.label.localeCompare(right.label, locale));
  }

  function toDisplayAssets(component: DataComponent): DisplayAsset[] {
    const assets = component.stac.raw.assets;
    if (!isRecord(assets)) return [];
    const allFindings = lintEnabled() ? getLintFindings(component, getPosition(component)) : [];
    return Object.entries(assets).map(([key, value]) => {
      const prefix = `/assets/${escapeJsonPointerSegment(key)}`;
      const assetFindings = allFindings.filter(finding => isUnderPointer(finding.path, prefix));
      if (!isRecord(value)) return { key, roles: [], findings: [], fields: [toDisplayField(component, key, value, 'asset', prefix)] };
      const roles = Array.isArray(value.roles) && value.roles.every(role => typeof role === 'string') ? value.roles : [];
      const href = typeof value.href === 'string' ? browserHref(value.href, component.href) : undefined;
      const title = getString(value, 'title');
      const skip = ['href', 'roles', 'title'].filter(field => getWarningsForPointer(component, `${prefix}/${field}`).length === 0
        && (field !== 'href' || href) && (field !== 'roles' || roles === value.roles || value.roles === undefined)
        && (field !== 'title' || title || value.title === undefined));
      const fields = toDisplayFields(component, value, 'asset', skip, prefix);
      const findings = assetFindings.filter(finding => !fields.some(field => isUnderPointer(finding.path, `${prefix}/${escapeJsonPointerSegment(field.key)}`)));
      return { key, href, title, roles, fields, findings };
    });
  }
  return { toDisplayField, toDisplayFields, toDisplayAssets };
}